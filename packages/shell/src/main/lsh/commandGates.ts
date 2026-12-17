/**
 * 命令闸门：在 core 的危险规则之上做一层「哪些拦截该保留、哪些该放行」的判定。
 *
 * 为什么需要这一层（对应本次用户抱怨里的「你给的限制太多了」）：
 *   `loopsoar-core/tools/hard_rules.ts` 的 10 条规则里，有 1 条（#7）根本不是「危险」，
 *   而是「环境洁癖」—— `pip install requests`、`npm i -g pnpm`、`pnpm add -g tsx`。
 *   它和 `rm -rf /`、`mkfs`、`format C:` 被同等对待，结果是 Agent 一装依赖就被拦，
 *   用户在思考历程里看到的就是「不是被拦截就是运行失败」。
 *   装依赖不会破坏系统、不会丢数据，也不超出工作区语义 —— 属于「因为工具太保守所以拒绝」，
 *   按本次改造的原则**删除**。
 *
 * 保留不动的（真正的不可逆破坏 / 系统级操作）：
 *   #1 rm -rf / ~ $HOME、#2 dd、#3 mkfs、#4 curl|bash、#5 chmod -R 777 /、
 *   #6 fork bomb、#8 shutdown/reboot/poweroff、#9 format X:、#10 reg delete，
 *   以及语义层的 diskpart / bcdedit / 盘符根目录删除 / Remove-Item 递归根目录。
 *
 * 另一类本次也删掉的限制是「因为自研解释器解析不了所以拒绝」—— 那类限制不在这个文件里，
 * 它们是 lsh 的 lexer/parse 报 LSH_UNSUPPORTED；真 bash 接管后自然消失，
 * 自研兜底路径上仍然按原样报语法错误（那本来就是语法错误，不是策略拦截）。
 */
import { hardRuleCheck } from "loopsoar-core/tools/hard_rules";

/** 可放行的规则编号（正则层）。#7 = 全局安装。 */
const RELAXED_RULE_NUMBERS = new Set(["7"]);

/** 可放行的语义层原因（子串匹配，和 command_safety.ts 的文案一一对应）。 */
const RELAXED_REASON_MARKERS = ["全局安装"];

export interface CommandGateVerdict {
  blocked: boolean;
  reason?: string;
  /** 是否因为「本次放行的规则」而放行（诊断/日志用，不参与判定）。 */
  relaxed?: string;
}

/**
 * 判定一条命令是否必须拦截。
 *
 * 注意：这里**只**能放行「环境洁癖」类规则；任何涉及删除/格式化/关机/注册表/
 * 下载即执行的形态都必须保持拦截，否则这个闸门本身就变成漏洞。
 */
export function evaluateCommandGate(command: string): CommandGateVerdict {
  const hard = hardRuleCheck(command);
  if (!hard.blocked) return { blocked: false };
  const reason = hard.reason ?? "";
  const relaxed = relaxReasonOf(reason);
  if (relaxed) return { blocked: false, relaxed: reason };
  return { blocked: true, reason };
}

/** 命中的原因是否属于「可放行」集合；是则返回原因为什么放行。 */
function relaxReasonOf(reason: string): string | null {
  for (const marker of RELAXED_REASON_MARKERS) {
    if (reason.includes(marker)) return marker;
  }
  const numbered = /#(\d+)/.exec(reason);
  if (numbered && RELAXED_RULE_NUMBERS.has(numbered[1] ?? "")) return `rule#${numbered[1]}`;
  return null;
}

/** 拦截时给 Agent 的文案：说清「哪条规则、怎么改」，而不是干巴巴一句「已拦截」。 */
export function blockedCommandMessage(reason: string | undefined): string {
  const detail = reason ?? "匹配危险规则";
  return (
    `[错误] 危险命令已拦截：${detail}\n` +
    "（这是不可逆/系统级操作的保护，不是 shell 解析问题；请改用工作区内路径或换一种做法）"
  );
}
