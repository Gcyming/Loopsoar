/**
 * 站点授权账本：归一化、覆盖语义、过期/撤销、坏数据可见。
 *
 * 这些用例守护的是「用户在弹窗里点的那一下到底授权了什么」——
 * 归一做错，就会变成"授权了 a.com 却对 b.com 生效"或"每个页面都要重新点"。
 */
import { describe, expect, it } from "vitest";
import {
  EMPTY_LEDGER,
  findGrant,
  isExpired,
  normalizeActions,
  normalizeOrigin,
  parseGrants,
  pruneGrants,
  revokeGrant,
  serializeGrants,
  upsertGrant,
  type GrantLedger,
} from "../../packages/core/src/browser/grants.ts";

const now = 1_000;

describe("normalizeOrigin", () => {
  it("丢弃路径/查询/片段，只保留 origin", () => {
    expect(normalizeOrigin("https://a.com/x/y?q=1#f")).toBe("https://a.com");
  });

  it("保留端口（不同端口是不同站点）", () => {
    expect(normalizeOrigin("http://127.0.0.1:3000/a")).toBe("http://127.0.0.1:3000");
    expect(normalizeOrigin("http://127.0.0.1:3001")).not.toBe(normalizeOrigin("http://127.0.0.1:3000"));
  });

  it("拒绝内部页/非 http/带凭据的 URL", () => {
    expect(normalizeOrigin("file:///etc/passwd")).toBeNull();
    expect(normalizeOrigin("chrome://settings")).toBeNull();
    expect(normalizeOrigin("javascript:alert(1)")).toBeNull();
    expect(normalizeOrigin("https://user:pass@a.com")).toBeNull();
    expect(normalizeOrigin("")).toBeNull();
  });
});

describe("normalizeActions", () => {
  it("未知动作被丢弃，顺序稳定", () => {
    expect(normalizeActions(["click", "boom", "read", "click"])).toEqual(["read", "click"]);
  });

  it("全未知 → 空数组", () => {
    expect(normalizeActions(["nope"])).toEqual([]);
  });
});

describe("upsertGrant", () => {
  it("同 origin 覆盖而不是累加（避免权限越点越多）", () => {
    const a = upsertGrant(EMPTY_LEDGER, { origin: "https://a.com", actions: ["read", "click"], now });
    const b = upsertGrant(a, { origin: "https://a.com/page", actions: ["read"], now: now + 1 });
    expect(b.entries).toHaveLength(1);
    expect(b.entries[0]?.actions).toEqual(["read"]);
  });

  it("空动作 = 撤销", () => {
    const a = upsertGrant(EMPTY_LEDGER, { origin: "https://a.com", actions: ["read"], now });
    expect(upsertGrant(a, { origin: "https://a.com", actions: [], now }).entries).toHaveLength(0);
  });

  it("带 ttl 自动算过期时间；不带就永不过期", () => {
    const withTtl = upsertGrant(EMPTY_LEDGER, { origin: "https://a.com", actions: ["read"], now, ttlMs: 500 });
    expect(withTtl.entries[0]?.expiresAt).toBe(1500);
    const forever = upsertGrant(EMPTY_LEDGER, { origin: "https://b.com", actions: ["read"], now });
    expect(forever.entries[0]?.expiresAt).toBeUndefined();
  });

  it("只写主机名时补 https 前缀", () => {
    const ledger = upsertGrant(EMPTY_LEDGER, { origin: "a.com", actions: ["read"], now });
    expect(ledger.entries[0]?.origin).toBe("https://a.com");
  });

  it("不可授权的地址被忽略（账本原样返回）", () => {
    expect(upsertGrant(EMPTY_LEDGER, { origin: "file:///x", actions: ["read"], now })).toBe(EMPTY_LEDGER);
  });

  it("多个 origin 按字典序排列（快照稳定）", () => {
    let ledger: GrantLedger = EMPTY_LEDGER;
    ledger = upsertGrant(ledger, { origin: "https://b.com", actions: ["read"], now });
    ledger = upsertGrant(ledger, { origin: "https://a.com", actions: ["read"], now });
    expect(ledger.entries.map((entry) => entry.origin)).toEqual(["https://a.com", "https://b.com"]);
  });
});

describe("revoke / prune / find", () => {
  const base = upsertGrant(upsertGrant(EMPTY_LEDGER, { origin: "https://a.com", actions: ["read"], now }), {
    origin: "https://b.com",
    actions: ["read"],
    now,
    ttlMs: 100,
  });

  it("撤销幂等，不影响其它站点", () => {
    const once = revokeGrant(base, "https://a.com");
    const twice = revokeGrant(once, "https://a.com/whatever");
    expect(twice.entries.map((entry) => entry.origin)).toEqual(["https://b.com"]);
  });

  it("prune 清掉过期条目并报告数量", () => {
    const result = pruneGrants(base, now + 200);
    expect(result.removed).toBe(1);
    expect(result.ledger.entries.map((entry) => entry.origin)).toEqual(["https://a.com"]);
  });

  it("findGrant 对过期条目返回 null（过期即无权）", () => {
    expect(findGrant(base, "https://b.com", now + 50)?.actions).toEqual(["read"]);
    expect(findGrant(base, "https://b.com", now + 200)).toBeNull();
    expect(findGrant(base, "https://a.com", now + 999_999)?.origin).toBe("https://a.com");
  });

  it("isExpired 对无过期时间的条目恒为 false", () => {
    expect(isExpired({ origin: "https://a.com", actions: ["read"], grantedBy: "user", at: 0 }, Number.MAX_SAFE_INTEGER)).toBe(false);
  });
});

describe("序列化 / 解析", () => {
  it("序列化稳定：同一账本得到同一字节串", () => {
    const ledger = upsertGrant(upsertGrant(EMPTY_LEDGER, { origin: "https://b.com", actions: ["click", "read"], now }), {
      origin: "https://a.com",
      actions: ["read"],
      now,
    });
    expect(serializeGrants(ledger)).toBe(serializeGrants({ version: 1, entries: [...ledger.entries].reverse() }));
  });

  it("往返一致（含 note 与 expiresAt）", () => {
    const ledger = upsertGrant(EMPTY_LEDGER, { origin: "https://a.com", actions: ["read"], now, ttlMs: 10, note: "调试用" });
    const parsed = parseGrants(serializeGrants(ledger));
    expect(parsed.corrupt).toEqual([]);
    expect(parsed.ledger.entries[0]).toMatchObject({ origin: "https://a.com", note: "调试用", expiresAt: 1010 });
  });

  it("空文件/空字符串 → 空账本，不报错", () => {
    expect(parseGrants("").ledger.entries).toEqual([]);
    expect(parseGrants(null).corrupt).toEqual([]);
  });

  it("坏 JSON → 空账本 + 一条 corrupt（fail-safe 到「全部要重新授权」）", () => {
    const parsed = parseGrants("{ not json");
    expect(parsed.ledger.entries).toEqual([]);
    expect(parsed.corrupt).toHaveLength(1);
  });

  it("坏条目不丢弃整份账本，但必须回报", () => {
    const text = JSON.stringify({
      version: 1,
      entries: [
        { origin: "https://good.com", actions: ["read"], grantedBy: "user", at: 1 },
        { origin: "file:///etc/passwd", actions: ["read"] },
        { origin: "https://empty.com", actions: [] },
        "nonsense",
      ],
    });
    const parsed = parseGrants(text);
    expect(parsed.ledger.entries.map((entry) => entry.origin)).toEqual(["https://good.com"]);
    expect(parsed.corrupt).toHaveLength(3);
  });

  it("同 origin 重复条目后者覆盖（不出现互相矛盾的记录）", () => {
    const text = JSON.stringify({
      version: 1,
      entries: [
        { origin: "https://a.com", actions: ["read"], grantedBy: "user", at: 1 },
        { origin: "https://a.com", actions: ["read", "click"], grantedBy: "session", at: 2 },
      ],
    });
    const parsed = parseGrants(text);
    expect(parsed.ledger.entries).toHaveLength(1);
    expect(parsed.ledger.entries[0]).toMatchObject({ actions: ["read", "click"], grantedBy: "session" });
  });
});
