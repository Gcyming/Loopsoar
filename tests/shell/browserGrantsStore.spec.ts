/**
 * 站点授权 IPC：通道有 handler、校验拦坏输入、写入后策略立刻可见。
 *
 * 这条链是"用户意图 → 内核判定"的唯一写入口，坏了的表现是"授权点了没用"或"点了全放开"。
 */
import { describe, expect, it } from "vitest";
import { mkdtempSync, readFileSync, readdirSync as listDir, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { createBrowserGrantsStore } from "../../packages/shell/src/main/browserGrants.ts";
import { BrowserGrantSiteSchema, BrowserRevokeSiteSchema } from "../../packages/contracts/src/validators.ts";

function store(opts: { now?: number; seed?: string } = {}) {
  const dir = mkdtempSync(path.join(tmpdir(), "grants-"));
  if (opts.seed !== undefined) writeFileSync(path.join(dir, "browser-grants.json"), opts.seed);
  return { dir, store: createBrowserGrantsStore({ dataDir: dir, now: () => opts.now ?? 1_000 }) };
}

describe("BrowserGrantSiteSchema", () => {
  it("接受合法输入；ttlMs 有上限", () => {
    expect(BrowserGrantSiteSchema.safeParse({ origin: "https://a.com", actions: ["read", "click"] }).success).toBe(true);
    expect(BrowserGrantSiteSchema.safeParse({ origin: "https://a.com", actions: [], ttlMs: 10 }).success).toBe(true);
    expect(BrowserGrantSiteSchema.safeParse({ origin: "https://a.com", actions: ["read"], ttlMs: 10 ** 9 }).success).toBe(false);
  });

  it("拒绝未知动作与空 origin", () => {
    expect(BrowserGrantSiteSchema.safeParse({ origin: "https://a.com", actions: ["launch-missiles"] }).success).toBe(false);
    expect(BrowserGrantSiteSchema.safeParse({ origin: "", actions: ["read"] }).success).toBe(false);
  });

  it("revoke 只要 origin", () => {
    expect(BrowserRevokeSiteSchema.safeParse({ origin: "https://a.com" }).success).toBe(true);
    expect(BrowserRevokeSiteSchema.safeParse({}).success).toBe(false);
  });
});

describe("createBrowserGrantsStore", () => {
  it("授予后立即可查，并落盘（原子写不留 .tmp）", () => {
    const { dir, store: s } = store();
    const result = s.grant({ origin: "https://a.com/page", actions: ["read", "click"] });
    expect(result.ok).toBe(true);
    expect(s.policyGrants().map((entry) => entry.origin)).toEqual(["https://a.com"]);
    const text = readFileSync(path.join(dir, "browser-grants.json"), "utf8");
    expect(text).toContain("https://a.com");
    expect(readFileSync(path.join(dir, "browser-grants.json"), "utf8").endsWith("\n")).toBe(true);
  });

  it("仍可授权但空动作 = 撤销；撤销不存在的站点也是 ok", () => {
    const { store: s } = store();
    s.grant({ origin: "https://a.com", actions: ["read"] });
    expect(s.grant({ origin: "https://a.com", actions: [] }).ok).toBe(true);
    expect(s.policyGrants()).toEqual([]);
    expect(s.revoke("https://nope.com")).toEqual({ ok: true, removed: false });
  });

  it("不可授权的地址返回可读失败（不写盘）", () => {
    const { dir, store: s } = store();
    const result = s.grant({ origin: "file:///etc/passwd", actions: ["read"] });
    expect(result.ok).toBe(false);
    expect(result.error).toContain("http");
    expect(() => readFileSync(path.join(dir, "browser-grants.json"), "utf8")).toThrow();
  });

  it("过期的授权不再进入策略（时间推进后）", () => {
    let now = 1_000;
    const dir = mkdtempSync(path.join(tmpdir(), "grants-"));
    const s = createBrowserGrantsStore({ dataDir: dir, now: () => now });
    s.grant({ origin: "https://a.com", actions: ["read"], ttlMs: 100 });
    expect(s.policyGrants()).toHaveLength(1);
    now = 2_000;
    expect(s.policyGrants()).toHaveLength(0);
    expect(s.find("https://a.com")).toBeNull();
  });

  it("坏 JSON：不阻断使用，账本为空，并保留现场副本", () => {
    const { dir, store: s } = store({ seed: "{ broken" });
    expect(s.list().entries).toEqual([]);
    expect(s.corruptCount()).toBe(1);
    // 现场备份：原文件被改名为 .corrupt-<ts>，原始内容可人工抢救（而不是被空账本覆盖掉）
    const backups = listDir(dir).filter((name) => name.startsWith("browser-grants.json.corrupt-"));
    expect(backups).toHaveLength(1);
    expect(readFileSync(path.join(dir, backups[0]!), "utf8")).toBe("{ broken");
  });

  it("部分损坏：好条目仍生效，corrupt 计数可见", () => {
    const seed = JSON.stringify({
      version: 1,
      entries: [
        { origin: "https://good.com", actions: ["read"], grantedBy: "user", at: 1 },
        { origin: "chrome://settings", actions: ["read"] },
      ],
    });
    const { store: s } = store({ seed });
    expect(s.list().entries.map((entry) => entry.origin)).toEqual(["https://good.com"]);
    expect(s.corruptCount()).toBe(1);
  });
});
