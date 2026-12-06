/**
 * 器魂 · 实践（工具层）：拿**外生数据**当裁判，核一条规则的成败。
 *
 * ## 为什么这个工具必须存在
 *
 * `core/src/soul/praxis.ts` 是整个器魂里最讲究的一层：它要求"外生场景卡"——
 * 结论不能由她自己叙述，必须来自外部观测。这个设计是对的，
 * 但它此前**没有数据源**（壳层从未注入过 cards），于是 763 行逻辑永远走空分支。
 *
 * 现在有两个外生源：
 *   · `file` —— 用户的数据文件（CSV / JSONL）。用户亲手给的观测，卡源 rank 3。
 *   · `page` —— 当前网页上的表格。**页面声称**，卡源 rank 2：可能过期、可能是错的。
 *     这个强弱差别必须让模型看见，否则它会把"某个页面这么写"当成"事实如此"。
 *
 * ## 边界（写清楚，免得又变成"用自己证明自己"）
 *
 *   · 目标列**从 features 里剔除**：规则不许直接读结论（否则 `is(result,pass)` 必然全对）。
 *   · 同列其它取值写 `false`（伪原子）：否则三值求值只会得到 `unknown`，规则永远无法被反驳。
 *   · 留出样本（每 5 行 1 行）：只在训练行上对上只能算 `partial`，不许说"验真了"。
 *   · 只读，不改任何东西；截断必须如实报告。
 */
import { z } from "zod";
import type { ToolDefinition, ToolRegistry, ToolResult } from "loopsoar-core/tools/registry";
import {
  describeCandidate,
  detectDelimiter,
  isBlankRow,
  mineCandidates,
  normalizeNumberCell,
  stripBom,
  practiceNote,
  rowNote,
  runPraxis,
  type PraxisCard,
  type PraxisRuleResult,
  type PraxisVerdict,
} from "loopsoar-core/soul";
import type { SoulLedgerStore } from "./soulLedger.js";
import { recordPraxisCards } from "./praxisCards.js";

/** 单次最多读多少行（够做统计判断，又不会把上下文打爆）。 */
const MAX_ROWS = 2_000;
/** 单列最多记多少个取值（超过就只记真事实：伪原子会把 features 撑爆）。 */
const MAX_DOMAIN = 60;

/** 把 CSV 一行切成字段（支持双引号包裹与转义引号；不引入依赖）。 */
function splitCsvLine(line: string): string[] {
  const out: string[] = [];
  let cell = "";
  let quoted = false;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i]!;
    if (quoted) {
      if (ch === '"') {
        if (line[i + 1] === '"') {
          cell += '"';
          i += 1;
        } else {
          quoted = false;
        }
      } else {
        cell += ch;
      }
      continue;
    }
    if (ch === '"') {
      quoted = true;
      continue;
    }
    if (ch === ",") {
      out.push(cell);
      cell = "";
      continue;
    }
    cell += ch;
  }
  out.push(cell);
  return out;
}

/**
 * 解析数据文件：CSV（含表头）或 JSONL（键即列名）。返回列名与行。
 *
 * 真实数据的四个坑在这里一次性处理（细节见 core/soul/dataset.ts）：
 *   · BOM：`\uFEFFcity` 与 `city` 是两个列名，用户按看得见的表头写 target 会"找不到列"；
 *   · 分隔符：分号/制表符导出（欧洲区域、网页复制）按逗号切只有一列；
 *   · 空行：Excel 尾部一整行逗号会被当成"一行数据"，结论列判不出 → 全进 skipped；
 *   · 千分位：`1,200` 会让"数值大小"的字符串比较静默错。
 *
 * 返回的 `notes` 是给用户看的"我替你做了什么"——静默修正比不修正更危险。
 */
export function parseDataset(text: string): {
  columns: string[];
  rows: Record<string, string>[];
  malformed: number;
  blankRows: number;
  delimiter: string;
  notes: string[];
} {
  const notes: string[] = [];
  const cleaned = stripBom(String(text ?? ""));
  if (cleaned !== String(text ?? "")) notes.push("已去掉文件开头的 BOM");
  const lines = cleaned.split(/\r?\n/).filter((line) => line.trim().length > 0);
  if (lines.length === 0) return { columns: [], rows: [], malformed: 0, blankRows: 0, delimiter: ",", notes };
  // JSONL：第一行以 { 开头即按 JSONL 处理（CSV 表头不会长这样）。
  if (lines[0]!.trimStart().startsWith("{")) {
    const rows: Record<string, string>[] = [];
    const columns = new Set<string>();
    let malformed = 0;
    for (const line of lines.slice(0, MAX_ROWS)) {
      try {
        const value = JSON.parse(line) as Record<string, unknown>;
        const row: Record<string, string> = {};
        for (const [key, raw] of Object.entries(value)) {
          if (raw === null || raw === undefined) continue;
          row[key] = typeof raw === "object" ? JSON.stringify(raw) : String(raw);
          columns.add(key);
        }
        rows.push(row);
      } catch {
        malformed += 1;
      }
    }
    return { columns: [...columns], rows, malformed, blankRows: 0, delimiter: "jsonl", notes };
  }
  const delimiter = detectDelimiter(lines[0]!);
  if (delimiter !== ",") notes.push(`按「${delimiter === "\t" ? "制表符" : delimiter}」分隔解析`);
  const splitLine = (line: string): string[] =>
    delimiter === "," ? splitCsvLine(line) : line.split(delimiter).map((cell) => cell.replace(/^"|"$/g, ""));
  const header = splitLine(lines[0]!).map((name) => name.trim()).filter(Boolean);
  const rows: Record<string, string>[] = [];
  let malformed = 0;
  let blankRows = 0;
  for (const line of lines.slice(1, MAX_ROWS + 1)) {
    const cells = splitLine(line);
    if (isBlankRow(cells)) {
      blankRows += 1;
      continue;
    }
    if (cells.length !== header.length) {
      malformed += 1;
      continue;
    }
    const row: Record<string, string> = {};
    header.forEach((name, index) => {
      // 数值归一：千分位/货币符号不处理的话，"数值大小"比较会静默错。
      row[name] = normalizeNumberCell(cells[index]!.trim());
    });
    rows.push(row);
  }
  if (blankRows > 0) notes.push(`跳过 ${blankRows} 个空行`);
  return { columns: header, rows, malformed, blankRows, delimiter, notes };
}

/** 把真值列的取值判成布尔（无法判定返回 null，进不了卡）。 */
function truthOf(value: string | undefined, trueValues: readonly string[]): boolean | null {
  const text = String(value ?? "").trim().toLowerCase();
  if (!text) return null;
  if (trueValues.includes(text)) return true;
  // 常见假值也认，其余一律"不知道"（不替用户猜）。
  if (["false", "0", "no", "n", "否", "假", "fail", "失败", "failed"].includes(text)) return false;
  return null;
}

function atomKey(column: string, value: string): string {
  return `is(${column.replace(/\s+/g, "_")},${value.replace(/\s+/g, "_")})`;
}

/** 卡源：用户文件是"亲手给的观测"，网页是"页面声称"——后者弱一档。 */
export type CardSource = "external_observation" | "external_api";

/**
 * 一行 → 一张卡：条件来自非目标列，expected 来自目标列（外生）。
 *
 * **必须同时写伪原子（`false`），否则规则永远无法被反驳。**
 * 只写真事实时，一行里没出现的条件键就是 `undefined`，三值求值把它当"不知道"，
 * 于是任何规则最多判成 partial——「验证」退化成「没找到反例」，
 * 这跟"用自己挑的例子证明自己"是同一种错，只是更隐蔽。
 */
export function rowsToCards(
  rows: readonly Record<string, string>[],
  opts: { target: string; trueValues: readonly string[]; source?: CardSource },
): { cards: PraxisCard[]; skipped: number; domain: Map<string, string[]> } {
  const domain = new Map<string, Set<string>>();
  for (const row of rows) {
    for (const [column, value] of Object.entries(row)) {
      if (column === opts.target || !value) continue;
      const set = domain.get(column) ?? new Set<string>();
      set.add(value);
      domain.set(column, set);
    }
  }
  const frozen = new Map<string, string[]>();
  for (const [column, values] of domain) frozen.set(column, [...values].slice(0, MAX_DOMAIN));

  const cards: PraxisCard[] = [];
  let skipped = 0;
  rows.forEach((row, index) => {
    const expected = truthOf(row[opts.target], opts.trueValues);
    if (expected === null) {
      skipped += 1;
      return;
    }
    const features: Record<string, boolean> = {};
    for (const [column, values] of frozen) {
      const actual = row[column];
      if (actual === undefined || actual === "") continue;
      for (const value of values) features[atomKey(column, value)] = value === actual;
    }
    if (Object.keys(features).length === 0) {
      skipped += 1;
      return;
    }
    cards.push({
      id: `row-${index + 1}`,
      features,
      expected,
      // 卡源决定这张卡能顶多少用（cardGate 会按来源给 rank）。
      source: opts.source ?? "external_observation",
      query: opts.target,
    } satisfies PraxisCard);
    // 留出样本：只在训练行上对上，只能算 partial（praxis 的四根桩子）。
    // 取法固定（每 5 行 1 行），否则同一份数据两次跑出不同档位。
    if (cards.length % 5 === 0) cards[cards.length - 1]!.holdout = true;
  });
  // 行数不足 5 行时上面一次都没标：把最后一行留出来，保证「验真」有样本可依。
  if (cards.length > 1 && !cards.some((card) => card.holdout === true)) {
    cards[cards.length - 1]!.holdout = true;
  }
  return { cards, skipped, domain: frozen };
}

function formatResult(result: PraxisRuleResult, columns: readonly string[], target: string, history: string): string {
  const head = `规则 ${result.expr}`;
  if (!result.syntaxOk) return `${head}：语法不合法（${result.note}）`;
  const lines = [
    `${head} → ${result.verdict}`,
    `命中 ${result.verified} / 反驳 ${result.refuted} / 无法判定 ${result.unavailableCount}（reach ${(result.reach * 100).toFixed(0)}%，accuracy ${(result.accuracy * 100).toFixed(0)}%）`,
  ];
  if (history) lines.push(history);
  if (result.counterexamples.length > 0) {
    lines.push(
      `反例行：${result.counterexamples.slice(0, 5).join("、")}` +
        (result.counterexamples.length > 5 ? ` 等 ${result.counterexamples.length} 行` : ""),
    );
  }
  // note 常常只是把反例再念一遍：有反例行时不再重复。
  if (result.note && result.counterexamples.length === 0) lines.push(result.note);
  lines.push("", `可用条件：${columns.map((c) => `is(${c},值)`).join(" / ")}；结论列是「${target}」`);
  return lines.join("\n");
}

export interface SoulToolsDeps {
  readFile: (sessionId: string | undefined, path: string) => Promise<string>;
  /** 从当前活动标签页抓第一张表并转成 CSV；没有表返回 null。 */
  readPageTable?: () => Promise<string | null>;
  /** 成长账（规则历史 + 反预测）；缺失时退化为"无历史"的单次验证。 */
  ledger?: SoulLedgerStore;
}

export function registerSoulTools(
  registry: ToolRegistry,
  deps: SoulToolsDeps | ((sessionId: string | undefined, path: string) => Promise<string>),
): void {
  // 兼容旧签名（只给 readFile）：工具层不必知道账本的存在。
  const env: SoulToolsDeps = typeof deps === "function" ? { readFile: deps } : deps;

  const tool: ToolDefinition = {
    name: "praxis_check",
    description:
      "在**外生数据**上验证一条规则是否成立。数据源：kind=file 读 CSV（首行表头）或 JSONL；" +
      "kind=page 抓当前网页上的表格（页面声称，可信度低于用户亲手给的文件）。" +
      "每行的非目标列变成条件 is(列,值)，目标列变成既成结果；你给一条 CHX 规则" +
      "（如 and(is(city,上海),is(tier,gold))），由解释器在整张表上求值并给出命中/反驳/无法判定与具体反例行。" +
      "规则读不到结论列，无法自证。若认为问题在数据而不在规则，用 doubt 交一条反预测，下一轮同 target 上会自动结算。" +
      "不知道从哪条规则下手时，用 mine=true 让工具从数据里统计候选（相关 ≠ 因果 ≠ 已验证，要你自己判断要不要验）。" +
      "同一规则在不同 dataset 上结论相反会被记为「不普适」，不是数据错了。只读，不修改任何内容。",
    permissions: { read: true },
    schema: z.object({
      kind: z.enum(["file", "page"]).optional(),
      path: z.string().min(1).max(1_000).optional(),
      /** 要验的规则；mine=true 时可以省略（那时只出候选，不判定）。 */
      rule: z.string().min(1).max(500).optional(),
      /** 结论列（外生真值）。 */
      target: z.string().min(1).max(120),
      /** 哪些取值算「成立」；缺省 true/1/yes/y/是/成功。 */
      trueValues: z.array(z.string().min(1).max(40)).max(10).optional(),
      /** 同一份数据上可以一次验多条规则（第一条是主规则）。 */
      rules: z.array(z.string().min(1).max(500)).max(6).optional(),
      /** 反预测：如果数据有问题，这条规则应当在数据上成立/不成立。针对主规则登记。 */
      doubt: z
        .object({
          counterRule: z.string().min(1).max(500),
          expectCounter: z.boolean(),
        })
        .optional(),
      /**
       * 只要候选（不判定）：从数据里统计"哪个取值和结论相关得异常明显"。
       * 候选产生过程不看她的任何说法，只看数据——这是它不算"自己出题"的原因。
       */
      mine: z.boolean().optional(),
      /** 数据集标识（缺省用 target）：跨数据集分歧靠它区分。 */
      dataset: z.string().min(1).max(120).optional(),
    }),
    execute: async (ctx): Promise<ToolResult> => {
      const params = ctx.params as {
        kind?: "file" | "page";
        path?: string;
        rule?: string;
        target?: string;
        trueValues?: string[];
        rules?: string[];
        doubt?: { counterRule: string; expectCounter: boolean };
        mine?: boolean;
        dataset?: string;
      };
      const kind = params.kind === "page" ? "page" : "file";
      const target = String(params.target ?? "").trim();
      if (!target) return { ok: false, content: "[错误] 缺少 target（结论列名）" };
      const rules = [params.rule, ...(params.rules ?? [])].filter(
        (r): r is string => typeof r === "string" && r.trim().length > 0,
      );
      // mine 只要候选、不判定，所以不需要 rule；其余模式必须给规则，否则没东西可验。
      if (rules.length === 0 && !params.mine) return { ok: false, content: "[错误] 至少给一条 rule（或 mine=true 只要候选）" };

      // ---- 取数据
      let text: string;
      let label: string;
      let cardSource: CardSource;
      if (kind === "page") {
        if (!env.readPageTable) return { ok: false, content: "[错误] 当前环境不支持从网页取表（未接入浏览器）" };
        const table = await env.readPageTable().catch(() => null);
        if (!table) {
          return {
            ok: false,
            content: "当前页面没有可解析的表格（table 元素为空或页面未就绪）。可以先 browser_snapshot 确认页面结构。",
          };
        }
        text = table;
        label = "当前网页表格";
        // 页面声称，不是已核验：卡源降一档，权重会跟着降。
        cardSource = "external_api";
      } else {
        const path = String(params.path ?? "").trim();
        if (!path) return { ok: false, content: "[错误] 缺少 path（kind=file 时必须给数据文件路径）" };
        try {
          text = await env.readFile(ctx.sessionId, path);
        } catch (err) {
          return { ok: false, content: `[错误] 读不到数据文件：${err instanceof Error ? err.message : String(err)}` };
        }
        label = `用户文件 ${path}`;
        cardSource = "external_observation";
      }

      const dataset = parseDataset(text);
      if (dataset.rows.length === 0) {
        return { ok: false, content: "数据里没有可解析的行（CSV 需要表头 + 数据行；JSONL 每行一个对象）。" };
      }
      if (!dataset.columns.includes(target)) {
        return { ok: false, content: `结论列「${target}」不在表头里。现有列：${dataset.columns.join(" / ")}` };
      }
      const trueValues = (params.trueValues ?? ["true", "1", "yes", "y", "是", "成功", "success", "pass"]).map((v) =>
        v.trim().toLowerCase(),
      );
      const { cards, skipped } = rowsToCards(dataset.rows, { target, trueValues, source: cardSource });
      if (cards.length === 0) {
        return {
          ok: false,
          content: `结论列「${target}」的取值无法判成成立/不成立（试过 ${trueValues.join(" / ")}）。可以用 trueValues 指定哪些值算成立。`,
        };
      }

      // ---- 只要候选：不判定，只把数据里最值得问的几个点摆出来
      if (params.mine) {
        const candidates = mineCandidates(dataset.rows, { target, trueValues });
        const head =
          `从 ${dataset.rows.length} 行里统计出 ${candidates.length} 个候选（相关 ≠ 因果 ≠ 已验证）` +
          (dataset.rows.length >= MAX_ROWS ? `｜只统计前 ${MAX_ROWS} 行` : "") +
          (dataset.notes.length > 0 ? `｜${dataset.notes.join("；")}` : "");
        if (candidates.length === 0) {
          return { ok: true, content: `${head}\n没有区分度明显、样本又够的取值——这本身就是个结论：这批数据里看不出简单规律。` };
        }
        const lines = candidates.map((c, index) => `${index + 1}. ${describeCandidate(c)}`);
        return {
          ok: true,
          content: [
            head,
            "",
            ...lines,
            "",
            "这些是候选，不是结论：要验就选一条交给 rule（同上加 target），由解释器在整张表上求值。",
            "如果你觉得某条候选被反驳是数据的问题，可以顺手交反预测：doubt={ counterRule, expectCounter }。",
          ].join("\n"),
        };
      }

      const ledger = env.ledger;
      /**
       * 待结算的反预测也必须**本轮求值**。
       *
       * 只把用户给的 rule 交给 runPraxis 的话，反预测那条永远拿不到 verdict，
       * 于是它永远挂起——"下一轮自动结算"成了一句空话。
       * 所以把同 target 的 counterRule 一并塞进 hypotheses（结果不展示，只用来结算）。
       */
      const pendingCounters = (ledger?.pending() ?? [])
        .filter((item) => item.target === target)
        .map((item) => item.counterRule)
        .filter((expr) => !rules.some((rule) => rule.replace(/\s+/g, "") === expr.replace(/\s+/g, "")));
      const hypotheses = [...rules, ...pendingCounters].map((expr) => ({ expr }));
      // ---- 跑规则（带上历史账：同一规则第二次被验时，置信度承接上次）
      const output = runPraxis({
        cards,
        hypotheses,
        ...(ledger ? { ledger: ledger.state().ledger } : {}),
      });
      // 把这次的外生卡交接给 chat 的 getSoulPraxis：下一轮起判定以指令形式进提示词，
      // 而不是只在这条工具结果里出现一次（出了这一轮，模型就忘了这批卡存在）。
      recordPraxisCards(cards, `${cardSource}:${target}`);
      // 展示只给用户问的那几条：反预测的结果通过"结算"一节给出，不混进主结果。
      const shown = output.results.filter((result) => rules.some((rule) => rule.replace(/\s+/g, "") === result.expr.replace(/\s+/g, "")));

      const verdicts = new Map<string, PraxisVerdict>(
        output.results.map((result) => [result.expr.replace(/\s+/g, ""), result.verdict]),
      );
      const settled = [];
      if (ledger) {
        ledger.saveLedger(output.ledger);
        if (params.doubt) {
          ledger.doubt({
            rule: rules[0]!,
            counterRule: params.doubt.counterRule,
            expectCounter: params.doubt.expectCounter,
            target,
          });
        }
        // 结算挂起的反预测：本轮也算出了它们的结论时立刻结算，不必等下一轮。
        settled.push(...ledger.settle({ target, verdicts }));
      }

      const header = [
        `在 ${cards.length} 行上求值（来源：${label}）` +
          (dataset.rows.length >= MAX_ROWS ? `｜只读了前 ${MAX_ROWS} 行，未覆盖全表` : "") +
          (skipped > 0 ? `｜${skipped} 行结论列无法判定，已跳过` : "") +
          (dataset.malformed > 0 ? `｜${dataset.malformed} 行列数不符，已跳过` : "") +
          // 解析层做过的修正必须说出来：静默修正比不修正更危险（用户会以为数据本来如此）。
          (dataset.notes.length > 0 ? `｜${dataset.notes.join("；")}` : ""),
        // 判定方与数据来源的强弱必须让模型看见，否则它会把「某个页面这么写」当成「事实如此」。
        cardSource === "external_observation"
          ? "判定方：解释器在该文件上求值（用户亲手给的观测）。"
          : "判定方：解释器在该网页表格上求值（**页面声称**，可能过期或本身有错，权重低于用户文件）。",
      ].join("\n");

      const body = shown.map((result) =>
        formatResult(result, dataset.columns, target, ledger ? rowNote(ledger.state(), result.expr) : ""),
      );

      // 记跨数据集观测：同一条规则以后在别处被反驳时，能认出"它不普适"而不是"数据错了"。
      const datasetId = String(params.dataset ?? target).trim() || target;
      if (ledger) {
        for (const result of shown) {
          if (result.verdict === "verified" || result.verdict === "refuted") {
            ledger.observe({ rule: result.expr, dataset: datasetId, verdict: result.verdict });
          }
        }
      }

      const growth: string[] = [];
      // 跨数据集分歧：这是第三种结论，既不是"命中"也不是"落空"。
      if (ledger) {
        for (const item of ledger.divergences()) {
          if (!shown.some((result) => result.expr.replace(/\s+/g, "") === item.rule.replace(/\s+/g, ""))) continue;
          growth.push(
            `跨数据集不一致：「${item.rule}」在 ${item.verifiedOn.join("、")} 上成立，在 ${item.refutedOn.join("、")} 上被反驳` +
              "——这是「规则不普适」，不是数据错了，也不是规则永远对。",
          );
        }
      }
      for (const item of settled) {
        growth.push(
          `反预测已结算：「${item.counterRule}」在数据上 ${item.actual ? "成立" : "不成立"}，` +
            `你的预测是 ${item.predicted ? "成立" : "不成立"} → ${item.hit ? "命中（数据确实有问题）" : "落空（数据没问题，是规则错了）"}`,
        );
      }
      const note = ledger ? practiceNote(ledger.state()) : "";
      if (note) growth.push(`成长账：${note}`);
      const anyRefuted = shown.some((result) => result.verdict === "refuted");
      if (anyRefuted && ledger && !params.doubt) {
        growth.push(
          "如果你认为问题在数据而不是规则，可以交一条反预测：doubt={ counterRule: \"...\", expectCounter: true|false }，下一轮自动结算。",
        );
      }

      return {
        ok: shown.some((result) => result.verdict === "verified"),
        content: [header, "", ...body, ...(growth.length > 0 ? ["", ...growth] : [])].join("\n"),
      };
    },
  };
  registry.register(tool);
}
