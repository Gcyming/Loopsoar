/**
 * 策略源 × 站点授权：账本决定"这个站能做什么"，deny 档连账本一起忽略。
 *
 * 这是"用户点的那一下到底生效没有"的回归线：
 *   ① allow 档 + 站点缩权 → 该站只能做授予的动作；
 *   ② deny 总开关 → 历史授权全部失效（否则等于绕过用户关掉的开关）；
 *   ③ 账本读取抛错 → 回到 total 档位，不让异常冒到策略层。
 */
import { describe, expect, it } from "vitest";
import { createBrowserPolicySource } from "../../packages/shell/src/main/browserPolicySource.ts";
import { decideBrowserAction } from "../../packages/core/src/browser/policy.ts";
import type { SiteGrant } from "../../packages/core/src/browser/policy.ts";

const grant = (origin: string, actions: SiteGrant["actions"]): SiteGrant => ({ origin, actions, grantedBy: "user" });

function decide(mode: "allow" | "confirm" | "deny", grants: SiteGrant[], url: string, action: "read" | "click" | "navigate") {
  const source = createBrowserPolicySource({
    permissions: () => ({ browser: mode }),
    grants: () => grants,
  });
  return decideBrowserAction(url, action, source());
}

describe("createBrowserPolicySource × 站点授权", () => {
  it("allow 档 + 站点只给 read → 该站 click 被拒、read 放行", () => {
    const grants = [grant("https://a.com", ["read"])];
    expect(decide("allow", grants, "https://a.com/x", "read").verdict).toBe("allow");
    const blocked = decide("allow", grants, "https://a.com/x", "click");
    expect(blocked.verdict).toBe("deny");
    expect(blocked.reason).toContain("https://a.com");
  });

  it("站点授权只影响该 origin，其它站仍按总档位", () => {
    const grants = [grant("https://a.com", ["read"])];
    expect(decide("allow", grants, "https://b.com", "click").verdict).toBe("allow");
  });

  it("deny 档：历史授权一并失效（总开关优先）", () => {
    const grants = [grant("https://a.com", ["read", "click", "navigate"])];
    const decision = decide("deny", grants, "https://a.com", "read");
    expect(decision.verdict).toBe("deny");
    expect(decision.code).toBe("SITE_NOT_GRANTED");
  });

  it("confirm 档 + 站点扩到 click → 该站 click 不再被站点层拒（仍可能进确认/敏感链）", () => {
    const grants = [grant("https://a.com", ["read", "click"])];
    const decision = decide("confirm", grants, "https://a.com", "click");
    expect(decision.verdict).toBe("allow");
  });

  it("账本读取抛错 → 按「没有站点授权」处理，不把异常抛给策略层", () => {
    const source = createBrowserPolicySource({
      permissions: () => ({ browser: "allow" }),
      grants: () => {
        throw new Error("账本损坏");
      },
    });
    expect(() => decideBrowserAction("https://a.com", "click", source())).not.toThrow();
    expect(decideBrowserAction("https://a.com", "click", source()).verdict).toBe("allow");
  });

  it("硬边界不受站点授权影响（私网/内部页仍拒）", () => {
    const grants = [grant("http://127.0.0.1:3000", ["read", "click", "navigate"]), grant("file://", ["read"])];
    // 回环默认拒绝（allowLoopback 默认关闭）：站点授权不能把这条硬边界打开。
    const loopback = decide("allow", grants, "http://127.0.0.1:3000/", "read");
    expect(loopback.verdict).toBe("deny");
    expect(loopback.code).toBe("LOOPBACK_AGENT");
    expect(decide("allow", grants, "file:///etc/passwd", "read").verdict).toBe("deny");
    expect(decide("allow", grants, "http://10.0.0.5/admin", "read").verdict).toBe("deny");
  });
});
