/**
 * 内核评测套件（CLI）：用真实内核组件跑一组「引擎级」场景，输出可对比的报告。
 *
 * 与单测的分工：
 *   · 单测（tests/…）验证单个模块的边界；
 *   · 这里验证**组合语义**：并发批顺序、审批多端、压缩切点、目标停止条件、树分支、子代理边界、
 *     日志缺口、工具决策链顺序 —— 这些都是"改了 A 影响 B"的地方。
 *
 * 用法：
 *   node node_modules/tsx/dist/cli.mjs scripts/kernel-eval.ts           # 人读
 *   node node_modules/tsx/dist/cli.mjs scripts/kernel-eval.ts --json    # 机器读（CI）
 * 退出码：全部通过 0，否则 1。
 */
import { EventLog } from "../packages/core/src/engine/events.ts";
import { analyzeRun, planRecovery, TOOL_OUTCOME_UNKNOWN } from "../packages/core/src/engine/recovery.ts";
import { EMPTY_LEDGER, findGrant, parseGrants, pruneGrants, serializeGrants, upsertGrant } from "../packages/core/src/browser/grants.ts";
import { decideBrowserAction } from "../packages/core/src/browser/policy.ts";
import { planAppend, appendEventStream, readJournal, serializeEvent } from "../packages/core/src/engine/journal.ts";
import { runToolBatch } from "../packages/core/src/engine/toolBatch.ts";
import { ApprovalBroker } from "../packages/core/src/approval.ts";
import { planCompaction, applyCompaction } from "../packages/core/src/engine/compaction.ts";
import { GoalRunner } from "../packages/core/src/engine/goal.ts";
import { SessionTree } from "../packages/core/src/engine/sessionTree.ts";
import { decideSubagent } from "../packages/core/src/engine/subagent.ts";
import { decideToolCall } from "../packages/core/src/toolPolicy.ts";
import { DEFAULT_PERMISSIONS } from "../packages/core/src/permissions.ts";
import { LOOP_SUMMARY_MARKER } from "../packages/core/src/contextCompress.ts";
import { check, formatEvalReport, runEvalSuite, type EvalScenario } from "../packages/core/src/engine/eval.ts";
import { decideAdvice, dedupeAdvice, renderAdvice } from "../packages/core/src/soul/advice.ts";

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

const perms = {
  file_read: { read: true },
  file_write: { read: true, write: true },
  terminal_run: { terminal: true },
  ask_user: { read: true },
} as Record<string, { read?: boolean; write?: boolean; terminal?: boolean; network?: boolean; browser?: boolean }>;

const scenarios: EvalScenario[] = [
  {
    name: "工具批：只读并发但结果按源序回灌",
    about: "并行不能改变模型看到的世界顺序；否则 A 的结果会串到 B",
    async run() {
      let inFlight = 0;
      let peak = 0;
      const started = Date.now();
      const outcome = await runToolBatch({
        calls: ["slow", "fast", "mid"].map((name, i) => ({ id: "c" + i, name, args: { ms: [60, 5, 20][i] } })),
        isConcurrencySafe: () => true,
        maxParallel: 4,
        execute: async (call) => {
          inFlight += 1;
          peak = Math.max(peak, inFlight);
          await sleep((call.args as { ms: number }).ms);
          inFlight -= 1;
          return { ok: true, content: call.name };
        },
      });
      const elapsed = Date.now() - started;
      return [
        check("真并发（峰值 3）", peak === 3, `peak=${peak}`),
        check("总耗时 < 串行之和", elapsed < 150, `elapsed=${elapsed}ms`),
        check("结果按源序", outcome.results.map((r) => r.call.name).join(",") === "slow,fast,mid"),
        check("完成序与源序不同（说明真的乱序完成）", outcome.completionOrder.join(",") !== "c0,c1,c2", outcome.completionOrder.join(",")),
      ];
    },
  },
  {
    name: "工具批：写类调用是并发屏障",
    about: "写操作不能被夹在并发组里（否则它看不到前面的读、又会被后面的读越过）",
    async run() {
      const order: string[] = [];
      await runToolBatch({
        calls: [
          { id: "a", name: "read1", args: {} },
          { id: "b", name: "read2", args: {} },
          { id: "w", name: "write", args: {} },
        ],
        isConcurrencySafe: (call) => call.name !== "write",
        maxParallel: 4,
        execute: async (call) => {
          order.push("start:" + call.name);
          await sleep(5);
          order.push("end:" + call.name);
          return { ok: true, content: call.name };
        },
      });
      const writeIndex = order.indexOf("start:write");
      const read1End = order.indexOf("end:read1");
      const read2End = order.indexOf("end:read2");
      return [
        check("写开始前两个读都已完成", writeIndex > read1End && writeIndex > read2End, order.join(" ")),
      ];
    },
  },
  {
    name: "审批：多端一次结算 + 全 pass 默认拒绝",
    about: "重连/多端不能重复询问；没人管时绝不自动放行",
    async run() {
      const broker = new ApprovalBroker({ timeoutMs: 500, voters: ["desktop", "mobile"] });
      const first = broker.request({ eventId: "e1", toolName: "browser_click" });
      const second = broker.request({ eventId: "e1", toolName: "browser_click" });
      const samePromise = first === second;
      broker.respond("e1", "desktop", "allow-once");
      const outcome = await first;
      const late = broker.respond("e1", "mobile", "deny");

      const broker2 = new ApprovalBroker({ timeoutMs: 500, voters: ["a", "b"] });
      const p2 = broker2.request({ eventId: "e2", toolName: "t" });
      broker2.respond("e2", "a", "pass");
      broker2.respond("e2", "b", "pass");
      const outcome2 = await p2;
      return [
        check("同一 eventId 返回同一 Promise", samePromise),
        check("一端点击即结算", outcome.choice === "allow-once" && outcome.by === "desktop"),
        check("另一端迟到应答被拒", late === false),
        check("全 pass 按拒绝结算", outcome2.choice === "deny" && outcome2.settledBy === "vote-exhausted"),
      ];
    },
  },
  {
    name: "压缩：切点不落在工具结果上，system 不进纪要",
    about: "切开工具交换会让上游 400；折叠 system 会毁掉 KV 前缀缓存",
    async run() {
      const messages: any[] = [{ role: "system", content: "稳定提示".repeat(50) }];
      for (let i = 0; i < 8; i++) {
        messages.push({ role: "user", content: "任务" + i + "会".repeat(400) });
        messages.push({ role: "assistant", content: "", tool_calls: [{ name: "file_read", args: {} }] });
        messages.push({ role: "tool", content: "结果" + i + "会".repeat(400) });
      }
      const plan = planCompaction(messages, { contextWindowTokens: 2_000, reserveTokens: 200, keepRecentTokens: 600, minKeepRecent: 2 });
      const applied = applyCompaction(messages, plan, {});
      const keptFirst = messages[plan.cut];
      const summary = applied.messages.find((m: any) => typeof m.content === "string" && m.content.startsWith(LOOP_SUMMARY_MARKER));
      return [
        check("确实触发压缩", plan.needed === true),
        check("保留段不以孤儿 tool 开头", keptFirst?.role !== "tool", String(keptFirst?.role)),
        check("生成一条纪要", Boolean(summary)),
        check("system 原文仍在首位", applied.messages[0] === messages[0]),
        check("压缩后 token 明显下降", plan.keptTokens < plan.usedTokens, `${plan.usedTokens}→${plan.keptTokens}`),
      ];
    },
  },
  {
    name: "目标循环：完成优先于预算，无进展即停",
    about: "做完了不能被报成预算耗尽；无人值守时空转必须自己停",
    async run() {
      const done = await new GoalRunner({ objective: "x", maxRounds: 5, tokenBudget: 10 }).run(async () => ({
        progressed: true,
        completed: true,
        tokens: 999,
      }));
      let idle = 0;
      const stuck = await new GoalRunner({ objective: "x", maxRounds: 10, noProgressRounds: 2 }).run(async () => {
        idle += 1;
        return { progressed: false };
      });
      return [
        check("完成优先于预算", done.reason === "completed", done.reason),
        check("无进展两轮即停", stuck.reason === "no-progress" && stuck.rounds === 2, `${stuck.reason}/${stuck.rounds}`),
        check("空转没有跑满上限", idle === 2, String(idle)),
      ];
    },
  },
  {
    name: "会话树：分支不丢 + 回滚可逆",
    about: "历史是资产：切分支只移动指针，回滚用追加条目表达",
    async run() {
      const tree = new SessionTree({ sessionId: "s1", now: () => 1 });
      const q = tree.appendMessage({ role: "user", content: "问题" });
      const a = tree.appendMessage({ role: "assistant", content: "答案 A" });
      tree.branchTo(q.id);
      tree.appendMessage({ role: "assistant", content: "答案 B" });
      const branchB = tree.replay().map((m) => m.content);
      const leaves = tree.leaves();
      tree.branchTo(a.id);
      const branchA = tree.replay().map((m) => m.content);
      const target = tree.appendMessage({ role: "assistant", content: "错答案" });
      tree.appendContextEdit(target.id, { content: "对答案" });
      const edited = tree.replay().map((m) => m.content);
      const original = (tree.entryById(target.id) as { message: { content: string } }).message.content;
      return [
        check("分支 B 上下文正确", branchB.join("|") === "问题|答案 B", branchB.join("|")),
        check("两条叶子并存", leaves.length === 2, String(leaves.length)),
        check("切回分支 A 正常", branchA.join("|") === "问题|答案 A", branchA.join("|")),
        check("回滚生效", edited.join("|") === "问题|答案 A|对答案", edited.join("|")),
        check("原文仍可取回", original === "错答案", original),
      ];
    },
  },
  {
    name: "子代理：工具面只减不增 + 深度拒绝",
    about: "委派不能成为提权通道；深度超限必须拒绝而不是降级",
    async run() {
      const parent = Object.keys(perms);
      const read = decideSubagent({ depth: 0 }, parent, (n) => perms[n], { maxDepth: 2 });
      const tooDeep = decideSubagent({ depth: 2 }, parent, (n) => perms[n], { maxDepth: 2 });
      const write = decideSubagent({ depth: 0, mode: "write" }, parent, (n) => perms[n], { maxDepth: 2 });
      return [
        check("read 模式无副作用工具", !read.tools.some((t) => t === "file_write" || t === "terminal_run"), read.tools.join(",")),
        check("read 模式不含 ask_user", !read.tools.includes("ask_user"), read.tools.join(",")),
        check("深度超限被拒", tooDeep.allowed === false && tooDeep.tools.length === 0),
        check("write 模式保留写工具", write.tools.includes("file_write"), write.tools.join(",")),
      ];
    },
  },
  {
    name: "日志：坏行可见 + 缺口如实报告 + 续写去重",
    about: "崩溃最多丢最后一行，且必须能看出丢了什么",
    async run() {
      const log = new EventLog({ now: () => 1 });
      for (let i = 0; i < 3; i++) log.append("assistant/delta", "s1", { text: String(i) });
      const text = log.all().map(serializeEvent).join("\n") + "\n" + '{"seq":4,"type":"assistant/del';
      const read = readJournal(text);
      const plan = planAppend(log.all().slice(0, 2), log.all());
      const lines: string[] = [];
      const sink = { append: (line: string) => lines.push(line), size: () => 0 };
      const stream = appendEventStream(sink);
      for (const event of log.all()) stream.push(event);
      for (const event of log.all()) stream.push(event);
      return [
        check("坏行被识别", read.corrupt.length === 1, String(read.corrupt.length)),
        check("好行仍可读", read.events.length === 3, String(read.events.length)),
        check("缺口/坏行如实报告", read.corrupt.length === 1 || read.gaps.length > 0),
        check("续写只写新帧", plan.write.length === 1, String(plan.write.length)),
        check("重复 push 去重", stream.stats().written === 3 && stream.stats().skipped === 3, JSON.stringify(stream.stats())),
      ];
    },
  },
  {
    name: "崩溃恢复：残缺工具调用被补齐，且不伪造成功",
    about: "assistant(tool_calls) 缺结果会让该会话每次请求都被上游 400",
    async run() {
      const log = new EventLog({ now: () => 1 });
      log.append("turn/start", "s1", { userText: "hi" }, { turn: 1 });
      log.append("tool/call", "s1", { toolCallId: "c1", toolName: "file_write", args: {} }, { turn: 1, step: 1 });
      const before = analyzeRun(log.all(), "s1");
      const { pending } = planRecovery(log.all(), "s1");
      for (const item of pending) {
        log.append(item.type, "s1", item.data, {
          ...(item.turn !== undefined ? { turn: item.turn } : {}),
          ...(item.step !== undefined ? { step: item.step } : {}),
        });
      }
      const after = analyzeRun(log.all(), "s1");
      const unknownResult = pending.find((p) => p.type === "tool/result")?.data as { result?: { ok?: boolean; error?: string } };
      return [
        check("中断被识别", before.interrupted === true && before.openToolCalls.length === 1),
        check("补的是未知而非成功", unknownResult?.result?.ok === false && unknownResult?.result?.error === TOOL_OUTCOME_UNKNOWN),
        check("收束事件已写入", pending.some((p) => p.type === "turn/end")),
        check("恢复后状态干净（幂等）", after.interrupted === false && after.openToolCalls.length === 0 && planRecovery(log.all(), "s1").pending.length === 0),
      ];
    },
  },
  {
    name: "站点授权：覆盖不累积 + 撤销 + 总开关优先",
    about: "授权是用户意图的持久记录：点第二次不该叠加权限，关掉总开关后历史授权必须失效",
    async run() {
      const at = 1_000;
      const once = upsertGrant(EMPTY_LEDGER, { origin: "https://a.com/x", actions: ["read", "click"], now: at });
      const twice = upsertGrant(once, { origin: "https://a.com/y", actions: ["read"], now: at + 1 });
      const revoked = upsertGrant(twice, { origin: "https://a.com", actions: [], now: at + 2 });
      const expired = pruneGrants(
        upsertGrant(EMPTY_LEDGER, { origin: "https://b.com", actions: ["read"], now: at, ttlMs: 10 }),
        at + 100,
      );
      const reparsed = parseGrants(serializeGrants(once));
      const allowed = decideBrowserAction("https://a.com/x", "read", { grants: once.entries, defaultActions: [] });
      // deny 总档的语义由壳层策略源实现（忽略账本），这里只验证它的结果形态：无授权 = 拒。
      const blockedDenyAll = decideBrowserAction("https://a.com/x", "read", { grants: [], defaultActions: [] });
      const siteScoped = decideBrowserAction("https://other.com", "read", { grants: once.entries, defaultActions: [] });
      return [
        check("同站点覆盖而非累积", twice.entries.length === 1 && twice.entries[0]!.actions.join(",") === "read", JSON.stringify(twice.entries)),
        check("空动作=撤销", revoked.entries.length === 0),
        check("过期即无权", expired.removed === 1 && findGrant(expired.ledger, "https://b.com", at + 100) === null),
        check("序列化往返一致", serializeGrants(reparsed.ledger) === serializeGrants(once) && reparsed.corrupt.length === 0),
        check("授权站点放行、其它站点不放行", allowed.verdict === "allow" && siteScoped.verdict === "deny", `${allowed.verdict}/${siteScoped.verdict}`),
        check("无授权即拒（deny 档的判定形态）", blockedDenyAll.verdict === "deny" && blockedDenyAll.code === "SITE_NOT_GRANTED", blockedDenyAll.code),
      ];
    },
  },
  {
    name: "工具决策链：白名单先于沙箱，未知工具不弹窗",
    about: "能力边界不该由沙箱代替 Agent 决定；弹窗不该为一个不存在的工具出现",
    async run() {
      const denied = decideToolCall({
        toolName: "file_read",
        args: { path: "a" },
        agent: { toolAllowlist: ["file_write"] },
        known: true,
        assembled: true,
        toolPermissions: { read: true },
        permissions: DEFAULT_PERMISSIONS,
        sandbox: { action: "allow", reason: "", level: 0 },
        rule: null,
        sensitiveAlwaysConfirm: true,
      });
      const unknown = decideToolCall({
        toolName: "ghost_tool",
        args: {},
        agent: {},
        known: false,
        assembled: true,
        permissions: DEFAULT_PERMISSIONS,
        sandbox: { action: "confirm", reason: "需要确认", level: 2 },
        rule: null,
        sensitiveAlwaysConfirm: true,
      });
      const autoConfirmSensitive = decideToolCall({
        toolName: "browser_click",
        args: { target: "立即支付" },
        agent: {},
        known: true,
        assembled: true,
        toolPermissions: { browser: true },
        permissions: { ...DEFAULT_PERMISSIONS, browser: "allow" },
        sandbox: { action: "allow", reason: "", level: 4 },
        rule: null,
        sensitiveAlwaysConfirm: true,
        autoConfirm: true,
      });
      return [
        check("白名单拒绝先于沙箱", denied.action === "deny" && denied.code === "agent-tool-denied", denied.code),
        check("未知工具在弹窗之前被拒", unknown.action === "deny" && unknown.code === "unknown-tool", unknown.code),
        check("无人值守仍拒绝敏感动作", autoConfirmSensitive.action === "deny", autoConfirmSensitive.code),
      ];
    },
  },
  {
    name: "器魂建议：默认沉默 + 只建议不执行 + 同批去重",
    about: "管家提醒的边界：没有积压就不说话；说了也标明可忽略；同一件事只说一次",
    run() {
      const silent = decideAdvice({ ruleCandidates: 1, memoryMergeable: 1 });
      const noisy = decideAdvice({ ruleCandidates: 9, memoryMergeable: 9, skillCandidates: 9, contextRatio: 0.99 });
      const text = renderAdvice(noisy);
      // 同一 key 出现两次（provider 可能重复给）：只应留一条。
      const dup = dedupeAdvice(
        [
          { kind: "rules", key: "rules-backlog", priority: 60, text: "A" },
          { kind: "rules", key: "rules-backlog", priority: 50, text: "B" },
        ],
        new Set(),
      );
      return [
        check("低于阈值 → 一个字都不说", silent.length === 0, `${silent.length} 条`),
        check("超过阈值 → 最多三条", noisy.length === 3, `${noisy.length} 条`),
        check("注入文本标明「不是指令」", text.includes("不是指令") && text.includes("忽略")),
        check("同批重复 key 只留一条", dup.length === 1, `${dup.length} 条`),
      ];
    },
  },
];

const jsonMode = process.argv.includes("--json");
const report = await runEvalSuite(scenarios, {
  timeoutMs: 8_000,
  onScenario: jsonMode ? undefined : (result) => {
    process.stderr.write(`${result.passed ? "✓" : "✗"} ${result.name}${result.failure ? " — " + result.failure : ""}\n`);
  },
});

if (jsonMode) process.stdout.write(JSON.stringify(report, null, 2) + "\n");
else process.stdout.write(formatEvalReport(report) + "\n");

process.exitCode = report.failed === 0 ? 0 : 1;
