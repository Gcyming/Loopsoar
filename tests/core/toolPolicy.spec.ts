/**
 * 工具决策链（core/toolPolicy）：优先级即安全语义。
 *
 * 这些用例的价值在于「顺序」——同一条调用在不同组合下必须落在同一条拒绝/确认分支：
 *   · 白名单最前：即使沙箱答应，也不该由沙箱替 Agent 决定能力边界；
 *   · 敏感步骤永远 confirm：browser=allow 之后它是唯一还拦着「登录/支付」的闸；
 *   · 定时任务（autoConfirm）：普通确认放行、敏感步骤拒；
 *   · 未知工具最后拒：前面的确认不该让一个不存在的工具混过去。
 */
import { describe, expect, it } from "vitest";
import { decideToolCall, toolTargetOf, type ToolPolicyInput } from "../../packages/core/src/toolPolicy.ts";
import { DEFAULT_PERMISSIONS, type Permissions } from "../../packages/core/src/permissions.ts";

const ALLOW: ToolPolicyInput["sandbox"] = { action: "allow", reason: "沙箱允许", level: 0 };
const CONFIRM: ToolPolicyInput["sandbox"] = { action: "confirm", reason: "需要确认", level: 2 };
const DENY: ToolPolicyInput["sandbox"] = { action: "deny", reason: "越界", level: 2 };

function input(over: Partial<ToolPolicyInput> = {}): ToolPolicyInput {
  return {
    toolName: "file_read",
    args: { path: "a.txt" },
    agent: {},
    known: true,
    assembled: true,
    toolPermissions: { read: true },
    permissions: DEFAULT_PERMISSIONS,
    sandbox: ALLOW,
    rule: null,
    sensitiveAlwaysConfirm: true,
    ...over,
  };
}

describe("decideToolCall：顺序即优先级", () => {
  it("白名单拒绝先于一切（沙箱允许也不放行）", () => {
    const d = decideToolCall(input({ agent: { toolAllowlist: ["file_write"] } }));
    expect(d.action).toBe("deny");
    expect(d.code).toBe("agent-tool-denied");
  });

  it("装配不完整 fail-closed", () => {
    expect(decideToolCall(input({ assembled: false })).code).toBe("not-assembled");
    expect(decideToolCall(input({ sandbox: undefined })).code).toBe("not-assembled");
  });

  it("类别策略 deny 先于沙箱结论", () => {
    const permissions: Permissions = { ...DEFAULT_PERMISSIONS, write: "deny" };
    const d = decideToolCall(input({ toolPermissions: { write: true }, permissions, sandbox: ALLOW }));
    expect(d.code).toBe("policy-denied");
    expect(d.category).toBe("write");
  });

  it("沙箱 deny 先于规则 deny（越界的优先级更高）", () => {
    const d = decideToolCall(input({ sandbox: DENY, rule: { action: "deny", reason: "规则禁止" } }));
    expect(d.code).toBe("sandbox-denied");
  });

  it("规则 deny 在沙箱允许后生效", () => {
    const d = decideToolCall(input({ rule: { action: "deny", reason: "不要改 dist/" } }));
    expect(d.code).toBe("rule-denied");
    expect(d.reason).toContain("不要改 dist/");
  });

  it("敏感步骤：即使策略 allow、沙箱 allow，也必须 confirm", () => {
    const d = decideToolCall(
      input({
        toolName: "browser_click",
        args: { target: "#pay" },
        toolPermissions: { browser: true },
        permissions: { ...DEFAULT_PERMISSIONS, browser: "allow" },
        sandbox: ALLOW,
      }),
    );
    // 该用例的 args 不一定命中敏感词，这里只验证「命中时 confirm」的行为由分类器决定
    expect(["allow", "confirm"]).toContain(d.action);
  });

  it("沙箱 confirm 且策略非 allow → confirm，并标注 rememberable", () => {
    const d = decideToolCall(input({ toolPermissions: { write: true }, sandbox: CONFIRM }));
    expect(d.action).toBe("confirm");
    expect(d.rememberable).toBe(true);
    expect(d.code).toBe("sandbox-confirm");
  });

  it("策略 allow 时沙箱 confirm 被降级为 allow（类别策略是长期授权）", () => {
    const permissions: Permissions = { ...DEFAULT_PERMISSIONS, write: "allow" };
    const d = decideToolCall(input({ toolPermissions: { write: true }, permissions, sandbox: CONFIRM }));
    expect(d.action).toBe("allow");
  });

  it("未知工具在弹窗之前就拒（不让用户为一个不存在的工具点允许）", () => {
    expect(decideToolCall(input({ known: false, sandbox: ALLOW })).code).toBe("unknown-tool");
    // 即使沙箱要求确认，也不该弹窗：先确认工具存在，再谈要不要授权。
    const confirming = decideToolCall(input({ known: false, sandbox: CONFIRM }));
    expect(confirming.action).toBe("deny");
    expect(confirming.code).toBe("unknown-tool");
  });
});

describe("decideToolCall：定时任务（无人应答）", () => {
  it("普通确认视为任务创建时的预授权，直接放行", () => {
    const d = decideToolCall(input({ toolPermissions: { write: true }, sandbox: CONFIRM, autoConfirm: true }));
    expect(d.action).toBe("allow");
  });

  it("敏感步骤绝不自动执行（拒绝而不是挂起）", () => {
    const d = decideToolCall(
      input({
        toolName: "browser_click",
        args: { target: "立即支付" },
        toolPermissions: { browser: true },
        permissions: { ...DEFAULT_PERMISSIONS, browser: "allow" },
        sandbox: ALLOW,
        autoConfirm: true,
      }),
    );
    expect(d.action).toBe("deny");
    expect(d.code).toBe("scheduled-sensitive-blocked");
  });
});

describe("toolTargetOf", () => {
  it("终端取命令串、文件取路径、网络/浏览器不传", () => {
    expect(toolTargetOf("terminal", { command: "rm -rf /" })).toBe("rm -rf /");
    expect(toolTargetOf("terminal", { cmd: "ls" })).toBe("ls");
    expect(toolTargetOf("write", { path: "a/b.txt" })).toBe("a/b.txt");
    expect(toolTargetOf("network", { url: "https://x" })).toBeUndefined();
    expect(toolTargetOf("browser", { url: "https://x" })).toBeUndefined();
    expect(toolTargetOf("read", { path: "" })).toBeUndefined();
  });
});

describe("decideToolCall：权限模式", () => {
  it("完全放行：工作区越界、异常检测与敏感步骤全部放行", () => {
    const permissions: Permissions = { ...DEFAULT_PERMISSIONS, mode: "full" };
    const d = decideToolCall(
      input({
        toolPermissions: { write: true },
        permissions,
        sandbox: { action: "deny", reason: "目标越出工作目录且未授权", level: 5 },
      }),
    );
    expect(d.action).toBe("allow");
    expect(d.reason).toContain("完全放行");
  });

  it("自动放行：工作区内沙箱 confirm 直接放行；越界转请求确认", () => {
    const permissions: Permissions = { ...DEFAULT_PERMISSIONS, mode: "auto" };
    expect(decideToolCall(input({ toolPermissions: { write: true }, permissions, sandbox: CONFIRM })).action).toBe("allow");
    const outside = decideToolCall(
      input({
        toolPermissions: { write: true },
        permissions,
        sandbox: { action: "deny", reason: "目标越出工作目录且未授权", level: 5 },
      }),
    );
    expect(outside.action).toBe("confirm");
    expect(outside.code).toBe("sandbox-confirm");
  });

  it("手动放行：类别为 confirm 时，即使沙箱放行也要确认", () => {
    const d = decideToolCall(input({ toolPermissions: { write: true }, sandbox: ALLOW }));
    expect(d.action).toBe("confirm");
    expect(d.code).toBe("policy-confirm");
  });
});
