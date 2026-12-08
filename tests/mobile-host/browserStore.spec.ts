/**
 * 浏览器数据持久化（收藏 / 历史 / 下载 / 主页）。
 *
 * 回归背景（用户实机）：收藏夹和历史"刷新一次就没了"——
 * 它们原来是 BrowserPage 里的 useState，与宿主无关。
 * 这里直接对 BrowserStore 做文件级验证：写入 → 新建实例 → 数据还在。
 */
import { afterEach, describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { BrowserStore } from "../../packages/mobile-host/src/browserStore.ts";

const dirs: string[] = [];
function tempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ls-browser-"));
  dirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

describe("BrowserStore", () => {
  it("收藏写入后新实例仍能读到（重启不丢）", () => {
    const dir = tempDir();
    const store = new BrowserStore(dir, () => 1000);
    const bookmark = store.addBookmark("https://example.com/a", "示例 A");
    expect(bookmark?.title).toBe("示例 A");
    store.flush();

    const reloaded = new BrowserStore(dir, () => 2000);
    expect(reloaded.snapshot().bookmarks).toHaveLength(1);
    expect(reloaded.snapshot().bookmarks[0]?.url).toBe("https://example.com/a");
  });

  it("同一 URL 不重复收藏", () => {
    const store = new BrowserStore(tempDir(), () => 1000);
    store.addBookmark("https://example.com", "A");
    expect(store.addBookmark("https://example.com", "A 又点了一次")).toBeNull();
    expect(store.snapshot().bookmarks).toHaveLength(1);
  });

  it("非 http(s) 地址拒绝收藏（不写脏数据）", () => {
    const store = new BrowserStore(tempDir(), () => 1000);
    expect(store.addBookmark("javascript:alert(1)", "x")).toBeNull();
    expect(store.snapshot().bookmarks).toHaveLength(0);
  });

  it("历史按 URL 聚合：同一页只一条，访问次数累加，时间刷新", () => {
    let now = 1000;
    const store = new BrowserStore(tempDir(), () => now);
    store.recordVisit("https://example.com", "第一次");
    now = 2000;
    store.recordVisit("https://example.com", "第二次");
    const history = store.snapshot().history;
    expect(history).toHaveLength(1);
    expect(history[0]?.visits).toBe(2);
    expect(history[0]?.title).toBe("第二次");
    expect(history[0]?.visitedAt).toBe(2000);
  });

  it("清空历史不影响收藏", () => {
    const store = new BrowserStore(tempDir(), () => 1000);
    store.addBookmark("https://a.example", "A");
    store.recordVisit("https://b.example", "B");
    expect(store.clearHistory()).toBe(1);
    expect(store.snapshot().history).toHaveLength(0);
    expect(store.snapshot().bookmarks).toHaveLength(1);
  });

  it("默认主页可改；非 http(s) 不接受（保持原值）", () => {
    const store = new BrowserStore(tempDir(), () => 1000);
    expect(store.setHome("https://duckduckgo.com")).toBe("https://duckduckgo.com");
    expect(store.setHome("file:///etc/passwd")).toBe("https://duckduckgo.com");
  });

  it("文件损坏时从空状态开始，不抛异常", () => {
    const dir = tempDir();
    fs.writeFileSync(path.join(dir, "browser.json"), "{ 这不是 JSON");
    const store = new BrowserStore(dir, () => 1000);
    expect(store.snapshot().history).toHaveLength(0);
    // home 默认为空 = 使用自带起始页（对齐 PC 的新标签页），不再是搜索引擎首页
    expect(store.snapshot().home).toBe("");
  });

  it("下载记录只保留最近 100 条", () => {
    let now = 0;
    const store = new BrowserStore(tempDir(), () => (now += 1));
    for (let i = 0; i < 120; i += 1) {
      store.recordDownload({ url: "https://x/" + i, name: "f" + i, bytes: i, status: "done" });
    }
    expect(store.snapshot().downloads).toHaveLength(100);
    // 最新的在最前
    expect(store.snapshot().downloads[0]?.name).toBe("f119");
  });
});
