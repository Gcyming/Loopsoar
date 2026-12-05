/**
 * 浏览器内核策略：origin 级授权 + 控制权状态机。
 *
 * 这些用例钉的是「Agent 凭什么能动手」这条线：
 *   · 内部页/私网/回环/黑名单是**硬拒**，任何站点授权都不可越过；
 *   · 未授权站点默认只读（能看不能动），写动作必须显式授予；
 *   · 敏感动作（支付/上传/剪贴板）即便已授权，也必须逐次确认；
 *   · 控制权只能由用户让渡，Agent 不能自说自话把控制权「让给用户」。
 */
import { describe, expect, it } from "vitest";
import {
  BrowserControl,
  BrowserControlRegistry,
  actionForTool,
  decideBrowserAction,
  defaultSiteGrant,
  hostBlocked,
  originOf,
  withActions,
  type SiteGrant,
} from "../../packages/core/src/browser/index.ts";

const grants: SiteGrant[] = [
  { origin: "https://example.com", actions: ["read", "navigate", "click", "type"], grantedBy: "user" },
  { origin: "https://readonly.example", actions: ["read"], grantedBy: "session" },
];

describe("decideBrowserAction：边界层是硬拒", () => {
  it("拒绝浏览器内部页与本地资源（连读都不给）", () => {
    for (const url of [
      "chrome://settings",
      "devtools://devtools/bundled/inspector.html",
      "file:///C:/Windows/win.ini",
      "javascript:alert(1)",
      "data:text/html,<h1>x</h1>",
      "loopsoar://start",
    ]) {
      const d = decideBrowserAction(url, "read", { grants });
      expect(d.verdict).toBe("deny");
      expect(d.code).toBe("INTERNAL_PAGE");
    }
  });

  it("拒绝非 http(s) 协议", () => {
    const d = decideBrowserAction("ftp://example.com/x", "read", { grants });
    expect(d.verdict).toBe("deny");
    expect(d.code).toBe("BAD_PROTOCOL");
  });

  it("Agent 默认不能访问回环与私网（即便站点已授权）", () => {
    const loop = decideBrowserAction("http://127.0.0.1:11434/api/tags", "read", {
      grants: [{ origin: "http://127.0.0.1:11434", actions: ["read"] }],
    });
    expect(loop.verdict).toBe("deny");
    expect(loop.code).toBe("LOOPBACK_AGENT");

    const priv = decideBrowserAction("http://192.168.1.1/admin", "read", { grants });
    expect(priv.code).toBe("PRIVATE_NETWORK");

    const meta = decideBrowserAction("http://169.254.169.254/latest/meta-data/", "read", { grants });
    expect(meta.code).toBe("PRIVATE_NETWORK");
  });

  it("显式放开回环后仍受站点授权约束", () => {
    const d = decideBrowserAction("http://localhost:3000/", "read", {
      grants: [{ origin: "http://localhost:3000", actions: ["read"] }],
      allowLoopback: true,
    });
    expect(d.verdict).toBe("allow");
    expect(d.origin).toBe("http://localhost:3000");
  });

  it("黑名单支持后缀形式，且带点边界（notexample.com 不误杀）", () => {
    expect(hostBlocked("a.example.com", [".example.com"])).toBe(".example.com");
    expect(hostBlocked("example.com", [".example.com"])).toBe(".example.com");
    expect(hostBlocked("notexample.com", [".example.com"])).toBeNull();
    const d = decideBrowserAction("https://bank.example.com/x", "read", {
      grants: [{ origin: "https://bank.example.com", actions: ["read"] }],
      blockedHosts: [".example.com"],
    });
    expect(d.code).toBe("SITE_BLOCKED");
  });
});

describe("decideBrowserAction：origin 级授权", () => {
  it("未授权站点默认只读：能看不能动", () => {
    expect(decideBrowserAction("https://news.site/a", "read", { grants }).verdict).toBe("allow");
    const click = decideBrowserAction("https://news.site/a", "click", { grants });
    expect(click.verdict).toBe("deny");
    expect(click.code).toBe("ACTION_NOT_GRANTED");
  });

  it("defaultActions=[] 时未授权站点连读都拒（最严格档）", () => {
    const d = decideBrowserAction("https://news.site/a", "read", { grants, defaultActions: [] });
    expect(d.verdict).toBe("deny");
    expect(d.code).toBe("SITE_NOT_GRANTED");
  });

  it("站点只授予读时，写动作被拒且原因写明已授予什么", () => {
    const d = decideBrowserAction("https://readonly.example/x", "type", { grants });
    expect(d.verdict).toBe("deny");
    expect(d.reason).toContain("read");
  });

  it("已授予动作按 origin 精确匹配（不做通配，防子域越权）", () => {
    const d = decideBrowserAction("https://evil.example.com/x", "click", {
      grants: [{ origin: "https://example.com", actions: ["read", "click"] }],
    });
    expect(d.verdict).toBe("deny");
    expect(d.code).toBe("ACTION_NOT_GRANTED");
  });

  it("授权过期后按未授权处理", () => {
    const d = decideBrowserAction("https://example.com/x", "click", {
      grants: [{ origin: "https://example.com", actions: ["read", "click"], expiresAt: 1000 }],
      now: () => 2000,
    });
    expect(d.verdict).toBe("deny");
  });
});

describe("decideBrowserAction：敏感动作逐次确认", () => {
  it("支付/上传/剪贴板即便已授权也要 confirm", () => {
    const site: SiteGrant = { origin: "https://bank.example", actions: ["read", "click", "type", "payment", "upload", "clipboard"] };
    for (const action of ["payment", "upload", "clipboard"] as const) {
      const d = decideBrowserAction("https://bank.example/x", action, { grants: [site] });
      expect(d.verdict).toBe("confirm");
      expect(d.code).toBe("SENSITIVE_ACTION");
    }
  });

  it("普通点击/输入在授权后直接放行（长任务不该每步弹窗）", () => {
    const site: SiteGrant = { origin: "https://shop.example", actions: ["read", "click", "type"] };
    expect(decideBrowserAction("https://shop.example/cart", "click", { grants: [site] }).verdict).toBe("allow");
    expect(decideBrowserAction("https://shop.example/cart", "type", { grants: [site] }).verdict).toBe("allow");
  });
});

describe("工具 → 动作类别", () => {
  it("读类工具归 read，动作类工具归对应类别（未登记工具按 click 从严）", () => {
    expect(actionForTool("browser_snapshot")).toBe("read");
    expect(actionForTool("browser_navigate")).toBe("navigate");
    expect(actionForTool("browser_type")).toBe("type");
    expect(actionForTool("browser_upload")).toBe("upload");
    expect(actionForTool("brand_new_tool")).toBe("click");
  });

  it("授权合并是纯函数（不原地改调用方数据）", () => {
    const base = defaultSiteGrant("https://a.example");
    const next = withActions(base, ["click", "type"]);
    expect(base.actions).toEqual(["read"]);
    expect(next.actions.sort()).toEqual(["click", "read", "type"]);
    expect(originOf("https://a.example/path?q=1")).toBe("https://a.example");
  });
});

describe("BrowserControl：控制权只能由用户让渡", () => {
  function make() {
    let t = 0;
    return new BrowserControl("tab-1", () => (t += 10));
  }

  it("初始 idle：Agent 不能直接动手", () => {
    const c = make();
    expect(c.canAct()).toBe(false);
    expect(c.blockedReason()).toContain("尚未取得");
  });

  it("acquire 后 Agent 可动手；release 回到 idle", () => {
    const c = make();
    expect(c.acquire().ok).toBe(true);
    expect(c.canAct()).toBe(true);
    expect(c.blockedReason()).toBeNull();
    expect(c.release().snapshot.state).toBe("idle");
    expect(c.canAct()).toBe(false);
  });

  it("用户接管后 Agent 一律不能动；用户交还才恢复", () => {
    const c = make();
    c.acquire();
    expect(c.takeover("u1").snapshot.heldBy).toBe("u1");
    expect(c.canAct()).toBe(false);
    expect(c.blockedReason()).toContain("用户已接管");
    // 任务结束不会把用户接管态冲掉
    expect(c.release().ok).toBe(false);
    expect(c.snapshot().state).toBe("user");
    expect(c.handBack().snapshot.state).toBe("agent");
    expect(c.canAct()).toBe(true);
  });

  it("Agent 不能自行让渡控制权给用户（防逃避责任判定）", () => {
    const c = make();
    c.acquire();
    const r = c.transition("user", "agent", "我让给用户");
    expect(r.ok).toBe(false);
    expect(r.error).toContain("不能自行让渡");
  });

  it("暂停后不能动手，恢复后回到 agent", () => {
    const c = make();
    c.acquire();
    c.pause();
    expect(c.canAct()).toBe(false);
    expect(c.blockedReason()).toContain("暂停");
    c.resume();
    expect(c.canAct()).toBe(true);
  });

  it("注册表按 tab 惰性创建，标签关闭后清理", () => {
    const reg = new BrowserControlRegistry(() => 1);
    expect(reg.activeAgentTab()).toBeNull();
    reg.get("t1").acquire();
    reg.get("t2");
    expect(reg.activeAgentTab()).toBe("t1");
    expect(reg.snapshots()).toHaveLength(2);
    expect(reg.drop("t1")).toBe(true);
    expect(reg.activeAgentTab()).toBeNull();
    // 重开同 id 标签不继承旧状态
    expect(reg.get("t1").snapshot().state).toBe("idle");
  });
});
