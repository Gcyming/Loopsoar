/**
 * 器魂的意向判断（soul/decide）——她是导演，不是替身演员。
 *
 * 这个模块回答一个问题：**这一句用户话，该走哪种模式、开哪几路锋刃、以什么算做到。**
 * 它不回答"任务该怎么拆"（那是借来的 LLM 的事），也不回答"这一步调哪个工具"
 * （那是 loop 执行器的事）。职责边界见 docs/器魂架构。
 *
 * 三条硬约束（写进实现，不靠调用方自觉）：
 *   1. **纯函数、零 IO**：同样输入必然同样输出，可单测、可回放、可审计。
 *   2. **不冒充能力**：抽不出验收标准就返回 null 并压低置信度，不猜。
 *   3. **不做安全决策**：这里只决定"开哪几路"，永不决定"这一路要不要确认"——
 *      后者是 permissions/sandbox 的职责，两者不可混。
 */
import {
  DELIVERY_WORDS,
  hasDeliverySignal,
  hitStages,
  stageViews,
} from "./stages.js";
import type { LoopStageId } from "loopsoar-contracts/schemas";

/** 四种模式：她"全权掌握"的具体含义。 */
export type SoulMode =
  /** 陪伴：用户没提任务，只说话。不碰工具，零成本。 */
  | "companion"
  /** 代劳：有意向 + 明确交付，开阶段让器去做。 */
  | "delegate"
  /** 求索：有意向但她不知道，驱动器去查，答案变成阅历。 */
  | "quest"
  /** 自省：问她自己的状态/能力/记忆，不碰工具。 */
  | "reflect";

export interface SoulDecision {
  mode: SoulMode;
  /** 建议开启的阶段；空数组 = 不动器。 */
  stages: LoopStageId[];
  /** 验收标准：做到什么算够。null = 抽不出，不冒充。 */
  acceptance: string | null;
  /** 为什么抽不出（或为什么这样抽）。 */
  acceptanceNote: string;
  /** 0–0.95；低于 0.5 时调用方应先问一句再动手。 */
  confidence: number;
  /** 决策理由（人话，给用户/日志看）。 */
  reason: string;
  /** 这个判断的依据类型：目前只有规则，未来才谈学习。 */
  basis: "rules";
  /**
   * 阶段之外单独放行的工具（默认没有）。
   *
   * 为什么需要它：求索要「不只靠浏览器搜索」——查不到时应当能问另一个模型
   *（delegate_research 起一个只读子代理，本质就是一次独立的模型调用）。
   * 但 delegate 阶段整套 18 把（含写文件/终端）远超求索所需，整路打开等于把「查」变成「干」。
   * 所以求索只额外放行「问模型」这一小组，其余仍然关着。
   */
  extraTools?: string[];
}

/** 招呼/感谢/告别/短确认 —— 这些明确不动器。 */
const COMPANION_RE: readonly RegExp[] = [
  /^(你好|您好|嗨|哈喽|哈啰|hi|hello|hey|早上好|下午好|晚上好|晚安|早安)[呀啊哦~～!！。.，, ]*$/i,
  /^(谢谢|多谢|感谢|thx|thanks|thank you)[你您啦啊!！。.，, ]*$/i,
  /^(再见|拜拜|晚安|回头见|下次见|bye|see you)[啦啊!！。.，, ]*$/i,
  /^(嗯+|哦+|好|好的|好呀|收到|明白|了解|ok|okay|行|可以|知道了)[啊呀!！。.，, ]*$/i,
];

/** 自指：在问她自己，不是在问世界。 */
const SELF_REF_WORDS: readonly string[] = [
  "你自己", "你了解你", "你有意识", "你是怎么想", "你学过", "你会什么",
  "你能做什么", "你有什么爱好", "你最近在忙", "你读过", "你的品味",
  "你的心情", "你的感受", "你记得", "经历了什么", "你想什么",
  "你是谁", "你叫什么", "你多大", "你现在心情", "你还好吗",
];

/** 疑问判据。故意保守：宁可判成陈述（走 companion），也不要误判成求索。 */
const QUESTION_TAIL_RE = /[?？]\s*$/;
const QUESTION_PARTICLE_RE = /(吗|么|呢)[?？]?\s*$/;
const QUESTION_AB_RE = /(.)不\1|(.)没\2/;
const QUESTION_WORDS: readonly string[] = [
  "什么", "为什么", "怎么", "怎样", "哪", "谁", "几", "多少", "是不是",
  "能不能", "会不会", "有没有", "要不要", "如何", "是否",
];

/** 验收约束的抽取线索。 */
const ACCEPT_WORDS: readonly string[] = [
  "要能", "可以按", "按", "要含", "要有", "要带", "至少", "不超过", "必须",
  "不能", "不要", "全部", "所有", "都", "每个", "完整", "覆盖",
];

/** 产物形态：落到什么文件里。 */
const ARTIFACT_RULES: readonly { re: RegExp; text: string }[] = [
  { re: /excel|xlsx|表格/i, text: "要落成可打开的表格文件" },
  { re: /word|docx/i, text: "要落成可打开的文档文件" },
  { re: /pdf/i, text: "要落成可打开的 PDF" },
  { re: /csv/i, text: "要落成可打开的 CSV" },
  { re: /json/i, text: "要落成合法 JSON" },
  { re: /图片|截图|png|jpg|jpeg/i, text: "要落成可查看的图片" },
  { re: /代码|脚本|py|ts|js/i, text: "要落成可运行的文件" },
];

/**
 * 只有这些动作词出现时，提到“代码/表格/JSON”等形态才意味着要落盘产物。
 * “解释这段代码”是读取与说明，不是创建文件；把后者当成验收会让小芽强迫模型写产物。
 */
const ARTIFACT_ACTION_RE = /整理成|导出|生成|做一个|写一个|落成|保存|输出|创建|重构|修复|改成|修改|实现|合并/;

function isCompanion(text: string): boolean {
  return COMPANION_RE.some((re) => re.test(text));
}

function isSelfReference(text: string): boolean {
  return SELF_REF_WORDS.some((word) => text.includes(word));
}

function isQuestion(text: string): boolean {
  const value = (text ?? "").trim().replace(/[。.]\s*$/, "");
  if (!value) return false;
  if (QUESTION_TAIL_RE.test(value)) return true;
  if (QUESTION_PARTICLE_RE.test(value)) return true;
  if (QUESTION_AB_RE.test(value)) return true;
  return QUESTION_WORDS.some((word) => value.includes(word));
}

/**
 * 抽验收标准。返回 null 表示"抽不出"——调用方必须把它当作"先问一句"的信号，
 * 而不是当作"没有约束"。
 *
 * 抽取来源优先级：
 *   ① 产物形态（excel/pdf/代码…）→ 一句确定的落地要求
 *   ② 显式约束片段（"要能…/按…排序/全部…"）→ 原样保留，不加工
 *   ③ 都没有 → null
 */
export function extractAcceptance(text: string): { acceptance: string | null; note: string } {
  const value = (text ?? "").trim();
  if (!value) return { acceptance: null, note: "空输入，没有可验收的内容。" };

  const parts: string[] = [];

  if (ARTIFACT_ACTION_RE.test(value)) {
    for (const rule of ARTIFACT_RULES) {
      if (rule.re.test(value) && !parts.includes(rule.text)) {
        parts.push(rule.text);
        break;
      }
    }
  }

  // 显式约束：按逗号/顿号/句号切，只保留含约束线索的片段（去重、限长）。
  const clauses = value.split(/[，,；;。\n]/).map((s) => s.trim()).filter(Boolean);
  for (const clause of clauses) {
    if (clause.length < 2 || clause.length > 40) continue;
    if (!ACCEPT_WORDS.some((word) => clause.includes(word))) continue;
    // "帮我…"这种是请求不是约束，排除
    if (DELIVERY_WORDS.some((word) => clause.startsWith(word))) continue;
    if (!parts.includes(clause)) parts.push(clause);
  }

  if (parts.length === 0) {
    return {
      acceptance: null,
      note: "用户说要动手但没给出可核对的产物或约束，我抽不出验收标准；必须先问一句。",
    };
  }
  return { acceptance: parts.slice(0, 4).join("；"), note: "从用户原话里的产物形态与显式约束抽取，未加工。" };
}

/**
 * 判断一句用户话该怎么走。
 *
 * 判定顺序即优先级（写死是为了可解释，不是为了聪明）：
 *   空 → 招呼 → 自指 → 有阶段命中且要交付 → 有阶段命中 → 只有交付信号 → 是问句 → 闲聊
 */
export function decide(rawText: string): SoulDecision {
  const text = (rawText ?? "").trim();

  if (!text) {
    return done("companion", [], "空输入，没有可判断的意向。", 0, null,
      "空输入，没有可验收的内容。");
  }

  const hits = hitStages(text);
  const delivers = hasDeliverySignal(text);
  const selfRef = isSelfReference(text);
  const asks = isQuestion(text);

  let mode: SoulMode;
  let reason: string;

  if (isCompanion(text)) {
    mode = "companion";
    reason = "这是招呼/感谢/告别/短确认，不需要动器。";
  } else if (selfRef && !delivers) {
    // 优先级高于阶段命中：「你现在心情怎么样」里的「怎么」会误命中 research，
    // 但语义上「问她自己的状态」与「去查资料」互斥。只有带明确交付时才让位。
    mode = "reflect";
    reason = "这是在问她自己，不涉及器物。";
  } else if (hits.length > 0 && (delivers || hits.includes("workspace") || hits.includes("interact"))) {
    mode = "delegate";
    reason = "有明确产物信号且需要动器，走代劳。";
  } else if (hits.length > 0) {
    mode = "quest";
    reason = "她在这些事上不一定知道，先驱动去查。";
  } else if (delivers) {
    // 「帮我看看」——用户表达了要动手，只是没说干什么。
    // 不猜；立 plan 并明确要求先问清。这是器魂该有的克制。
    mode = "delegate";
    reason = "用户表达了要动手，但没说清干什么，先立计划问清。";
  } else if (asks) {
    mode = "quest";
    reason = "是个问句但她可能答不上，走求索。";
  } else {
    mode = "companion";
    reason = "没有任务信号，当聊天。";
  }

  // ---- 阶段裁剪
  let stages: LoopStageId[];
  if (mode === "companion" || mode === "reflect") {
    stages = [];
  } else if (mode === "quest") {
    stages = ["research"];
    if (hits.includes("browse")) stages.push("browse");
  } else {
    stages = [...hits];
    if (stages.length === 0) stages = ["plan"];
    if (stages.length >= 3 && !stages.includes("plan")) {
      stages.unshift("plan"); // 路数一多必须先立计划
    }
    const asksOldContext = ["以前", "上次", "记忆", "经验"].some((w) => text.includes(w));
    if (asksOldContext && !stages.includes("delegate")) stages.push("delegate");
  }

  // ---- 验收标准
  let acceptance: string | null;
  let acceptanceNote: string;
  if (mode === "delegate" && hits.length === 0) {
    acceptance = null;
    acceptanceNote = "用户说要动手但没说清做什么，我抽不出验收标准；必须先问一句。";
  } else if (mode === "companion" || mode === "reflect") {
    acceptance = null;
    acceptanceNote = "这一模式不动器，不需要验收标准。";
  } else {
    const extracted = extractAcceptance(text);
    acceptance = extracted.acceptance;
    acceptanceNote = extracted.note;
  }

  // ---- 置信度：交付信号 + 命中路数；抽不出验收时压低。
  let confidence = (delivers ? 0.4 : 0) + Math.min(0.4, 0.13 * hits.length);
  if (mode === "delegate" && acceptance === null && hits.length === 0) {
    confidence = Math.min(confidence, 0.4);
  }
  confidence = Math.round(Math.min(0.95, Math.max(0, confidence)) * 100) / 100;

  // 求索：除检索两把外，再放行「问模型」这一小组（用户 m01735 的明确要求：不要只局限在浏览器搜索）。
  return done(mode, stages, reason, confidence, acceptance, acceptanceNote, mode === "quest" ? QUEST_ASK_TOOLS : undefined);
}

/** 求索时额外放行的「问模型」工具（只读子代理 + 回查它的记录）。 */
const QUEST_ASK_TOOLS: readonly string[] = ["delegate_research", "subagent_tasks", "subagent_read"];

function done(
  mode: SoulMode,
  stages: LoopStageId[],
  reason: string,
  confidence: number,
  acceptance: string | null,
  acceptanceNote: string,
  extraTools?: readonly string[],
): SoulDecision {
  return {
    mode,
    stages,
    acceptance,
    acceptanceNote,
    confidence,
    reason,
    basis: "rules",
    ...(extraTools && extraTools.length > 0 ? { extraTools: [...extraTools] } : {}),
  };
}

/** 模式的中文短名（界面标签用；「不动器」这类内部术语不进界面）。 */
export const SOUL_MODE_LABEL: Readonly<Record<SoulMode, string>> = {
  companion: "寒暄",
  delegate: "代劳",
  quest: "求索",
  reflect: "自省",
};

/**
 * 一行短说明（界面用）。
 *
 * 为什么不是 explain：explain 是**审计文本**，会把「哪几路、几把工具、验收标准」全摊开；
 * 塞进聊天气泡就是噪音（用户第一反应是"这串是什么"）。界面只要一个能一眼扫过的标签，
 * 详细判断留在日志与时间线里（explain 仍是它的唯一产地）。
 */
export function shortExplain(decision: SoulDecision): string {
  const label = SOUL_MODE_LABEL[decision.mode] ?? decision.mode;
  if (decision.stages.length === 0) return `${label} · 不改动工具面`;
  return `${label} · 开 ${decision.stages.length} 路`;
}

/**
 * 决策的可读解释：把「开哪几路、能砍什么」摊开给用户/日志（审计文本，不进聊天气泡）。
 * 用于 UI 时间线与审计——器魂的判断必须是可见的，不能只给结果。
 */
export function explain(decision: SoulDecision): string {
  if (decision.stages.length === 0) {
    return `【${decision.mode}】${decision.reason}（不动器）`;
  }
  const views = new Map(stageViews().map((v) => [v.id, v]));
  const lines = decision.stages.map((id) => {
    const view = views.get(id);
    if (!view) return `· ${id}`;
    return `· ${view.name}（${view.toolCount} 把）：${view.when}`;
  });
  return [
    `【${decision.mode}】${decision.reason}`,
    `开这几路：`,
    ...lines,
    `验收：${decision.acceptance ?? "（未定）"}${decision.acceptance ? "" : " —— " + decision.acceptanceNote}`,
  ].join("\n");
}
