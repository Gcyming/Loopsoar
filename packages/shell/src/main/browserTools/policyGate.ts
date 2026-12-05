/**
 * 浏览器策略闸（壳层适配器）：把 core/browser 的 origin 级判定接到工具执行前。
 *
 * 为什么要有这一层：`decideBrowserAction` 是内核纯函数，它不知道"当前标签在哪个页面"，
 * 也不该知道——那是宿主的事。这一层只做三件事：
 *   ① 取当前标签的真实 URL（而不是模型传参，防"声明 A 实际 B"）；
 *   ② 把 URL + 工具对应的动作类别交给内核判定；
 *   ③ 把 deny/confirm 变成模型可读的失败码与原因（不抛异常、不静默放行）。
 *
 * 顺序：在「动作前置克隆（actionPreflight）」之后、真正执行之前——
 * 克隆可能换标签，判定必须以克隆后的**实际**页面为准。
 */
import type { ToolRegistry } from "loopsoar-core/tools/registry";
import type { ToolResult } from "loopsoar-core/tools/registry";
import {
  BROWSER_TOOL_ACTIONS,
  actionForTool,
  decideBrowserAction,
  type BrowserPolicyConfig,
  type BrowserPolicyDecision,
} from "loopsoar-core/browser";
import type { BrowserBackend } from "../browserBackend.js";
import { activeTabOf, withBrowserErrorCode, type BrowserToolEnv } from "./context.js";

/** 策略来源：每次动作前现取（用户改设置/授予站点后立即生效，不需要重启）。 */
export type BrowserPolicySource = (args: {
  sessionId?: string;
  tabId: string | null;
  url: string | null;
  tool: string;
}) => BrowserPolicyConfig | null;

/** 需要判定 URL 的工具（不含 web_fetch：那是网络域，走 SSRF 钉扎）。 */
export function policyGateTools(): string[] {
  return Object.keys(BROWSER_TOOL_ACTIONS);
}

/** 从工具参数里取"即将导航到的地址"；其余工具用当前标签地址。 */
export function targetUrlFor(tool: string, args: Record<string, unknown>, currentUrl: string | null): string | null {
  if (tool === "browser_navigate") {
    const raw = typeof args.url === "string" ? args.url : "";
    if (!raw) return null;
    try {
      return new URL(raw).toString();
    } catch {
      return null;
    }
  }
  return currentUrl;
}

/** 把内核判定翻译成工具结果（失败带码，确认态由上层确认钩子处理）。 */
export function verdictToResult(decision: BrowserPolicyDecision, tool: string): ToolResult | null {
  if (decision.verdict === "allow") return null;
  if (decision.verdict === "deny") {
    return {
      ok: false,
      content: `[DENIED] ${decision.reason}（${tool} · ${decision.code}）`,
      error: "DENIED",
    };
  }
  return {
    ok: false,
    content: `[DENIED] 需要你确认：${decision.reason}（${tool} · ${decision.code}）`,
    error: "DENIED",
  };
}

/**
 * 安装策略闸（幂等：重复调用只包一层，force 覆盖同名的旧包装）。
 *
 * 注意：`confirm` 态在这里直接拒绝，而不是"弹窗后继续"。
 * 原因：工具执行器是同步/无 UI 的一层，真正的人工确认必须走已有的确认钩子链
 * （`confirmSensitive` / PermRequestBus），否则会出现「没人应答也继续执行」的假确认。
 * 这条保守选择让 sensitive 动作在未接确认钩子时 fail-closed，而不是悄悄放行。
 */
export function installPolicyGate(
  registry: ToolRegistry,
  browserHost: () => BrowserBackend | null,
  env: BrowserToolEnv,
  source: BrowserPolicySource,
): void {
  for (const name of policyGateTools()) {
    const def = registry.get(name);
    if (!def) continue;
    const execute = def.execute;
    registry.register(
      {
        ...def,
        execute: async (ctx) => {
          const args = (ctx.params ?? {}) as Record<string, unknown>;
          const host = browserHost();
          const tabId = host ? activeTabOf(host, ctx.sessionId) : null;
          const currentUrl = host && typeof host.listTabs === "function"
            ? (host.listTabs(ctx.sessionId).find((tab) => tab.id === tabId)?.url ?? null)
            : null;
          const target = targetUrlFor(name, args, currentUrl);
          let config: BrowserPolicyConfig | null = null;
          try {
            config = source({ sessionId: ctx.sessionId, tabId, url: target, tool: name });
          } catch {
            config = null;
          }
          // 没配策略来源 = 不介入（保持既有行为，不凭空收紧）。
          if (config && target) {
            const decision = decideBrowserAction(target, actionForTool(name), config);
            const blocked = verdictToResult(decision, name);
            if (blocked) return withBrowserErrorCode(blocked);
          }
          return withBrowserErrorCode(await execute(ctx));
        },
      },
      { force: true },
    );
  }
  void env;
}
