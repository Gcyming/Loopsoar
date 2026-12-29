import { describe, expect, it } from "vitest";
import {
  combineScreenVerdicts,
  evaluateScreenPolicy,
  evaluateSharedToolPolicy,
  type ScreenPolicyInput,
} from "../../packages/services/src/screenPolicy.ts";

const base: ScreenPolicyInput = {
  browserControl: true,
  permissions: { browser: "allow" },
  permissionsHealthy: true,
  policyHealthy: true,
  grantsHealthy: true,
  policyConfig: {
    defaultActions: ["read", "click", "type", "navigate", "download", "upload", "clipboard", "payment"],
    allowLoopback: false,
    sensitiveConfirm: true,
  },
  url: "https://allowed.example/form",
  action: "click",
  control: "agent",
  sandbox: "allow",
  sensitive: false,
};

describe("屏幕策略组合", () => {
  it("拒绝永远压过确认与允许，空结论默认拒绝", () => {
    expect(combineScreenVerdicts(["allow", "confirm", "deny"])).toBe("deny");
    expect(combineScreenVerdicts(["allow", "confirm"])).toBe("confirm");
    expect(combineScreenVerdicts(["allow", "allow"])).toBe("allow");
    expect(combineScreenVerdicts([])).toBe("deny");
  });

  it("会话开关关闭、权限策略异常、站点策略或账本异常都 fail-closed", () => {
    expect(evaluateScreenPolicy({ ...base, browserControl: false })).toMatchObject({
      verdict: "deny",
      code: "BROWSER_CONTROL_OFF",
    });
    expect(evaluateScreenPolicy({ ...base, permissionsHealthy: false })).toMatchObject({
      verdict: "deny",
      code: "POLICY_SOURCE_ERROR",
    });
    expect(evaluateScreenPolicy({ ...base, policyHealthy: false })).toMatchObject({
      verdict: "deny",
      code: "POLICY_SOURCE_ERROR",
    });
    expect(evaluateScreenPolicy({ ...base, grantsHealthy: false })).toMatchObject({
      verdict: "deny",
      code: "GRANT_LEDGER_ERROR",
    });
  });

  it("缺少真实 URL、无本地控制权、权限/沙箱/站点拒绝均不可被 allow 覆盖", () => {
    expect(evaluateScreenPolicy({ ...base, url: null })).toMatchObject({
      verdict: "deny",
      code: "NO_ACTUAL_URL",
    });
    expect(evaluateScreenPolicy({ ...base, control: "user" })).toMatchObject({
      verdict: "deny",
      code: "NO_LOCAL_CONTROL",
    });
    expect(evaluateScreenPolicy({ ...base, permissions: { browser: "deny" } }).verdict).toBe("deny");
    expect(evaluateScreenPolicy({ ...base, sandbox: "deny" }).verdict).toBe("deny");
    expect(evaluateScreenPolicy({ ...base, url: "ftp://allowed.example/file" }).verdict).toBe("deny");
    expect(evaluateScreenPolicy({ ...base, url: "http://127.0.0.1:11434/" }).verdict).toBe("deny");
  });

  it("站点动作未授权拒绝；普通确认与敏感动作保持 confirm", () => {
    const readOnly = {
      ...base,
      policyConfig: { ...base.policyConfig, defaultActions: ["read"] as const },
    };
    expect(evaluateScreenPolicy({ ...readOnly, action: "click" })).toMatchObject({
      verdict: "deny",
    });
    expect(evaluateScreenPolicy({ ...base, action: "payment" })).toMatchObject({
      verdict: "confirm",
    });
    expect(evaluateScreenPolicy({ ...base, permissions: { browser: "confirm" } })).toMatchObject({
      verdict: "confirm",
    });
    expect(evaluateScreenPolicy({ ...base, sensitive: true, action: "click" })).toMatchObject({
      verdict: "confirm",
      code: "SENSITIVE_ACTION",
    });
  });

  it("普通工具执行器与屏幕分支复用同一条 core 权限决策", () => {
    const permissions = {
      mode: "custom" as const,
      read: "allow" as const,
      write: "confirm" as const,
      terminal: "confirm" as const,
      network: "confirm" as const,
      browser: "confirm" as const,
    };
    expect(evaluateSharedToolPolicy({
      toolName: "file_read",
      args: { path: "README.md" },
      agent: {},
      known: true,
      assembled: true,
      toolPermissions: { read: true },
      permissions,
      sandbox: { action: "allow", reason: "工作区内", level: 2 },
    })).toMatchObject({ action: "allow", category: "read" });

    expect(evaluateSharedToolPolicy({
      toolName: "browser_click",
      args: { target: "立即支付" },
      agent: { toolAllowlist: ["browser_click"] },
      known: true,
      assembled: true,
      toolPermissions: { browser: true },
      permissions: { ...permissions, browser: "deny" },
      sandbox: { action: "allow", reason: "允许", level: 4 },
    })).toMatchObject({ action: "deny", code: "policy-denied" });
  });
});
