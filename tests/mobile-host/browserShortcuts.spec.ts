/**
 * 浏览器起始页的快捷方式（手动钉的那部分）。
 *
 * 与"按访问次数自动生成"并存：钉住的不受访问次数影响，也不会被自动项挤掉。
 */
import { describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { BrowserStore } from "../../packages/mobile-host/src/browserStore.ts";

const temp = () => fs.mkdtempSync(path.join(os.tmpdir(), "ls-bsc-"));

describe("浏览器快捷方式", () => {
  it("钉住后能从快照里读到，且跨重启存活", () => {
    const dir = temp();
    const store = new BrowserStore(dir);
    store.addShortcut("https://www.bing.com", "必应");
    store.flush();
    const reopened = new BrowserStore(dir);
    expect(reopened.snapshot().shortcuts.map((item) => item.title)).toEqual(["必应"]);
  });

  it("重复 URL 不重复钉", () => {
    const store = new BrowserStore(temp());
    expect(store.addShortcut("https://a.example", "A")).not.toBeNull();
    expect(store.addShortcut("https://a.example", "A 再来")).toBeNull();
    expect(store.snapshot().shortcuts).toHaveLength(1);
  });

  it("非 http(s) 一律拒绝（不钉 javascript: 之类）", () => {
    const store = new BrowserStore(temp());
    expect(store.addShortcut("javascript:alert(1)", "x")).toBeNull();
    expect(store.addShortcut("ftp://a.example", "y")).toBeNull();
    expect(store.snapshot().shortcuts).toHaveLength(0);
  });

  it("能按 id 移除；移除不存在的返回 false", () => {
    const store = new BrowserStore(temp());
    const created = store.addShortcut("https://b.example", "B");
    expect(created).not.toBeNull();
    expect(store.removeShortcut("nope")).toBe(false);
    expect(store.removeShortcut(created!.id)).toBe(true);
    expect(store.snapshot().shortcuts).toHaveLength(0);
  });

  it("最多保留 12 个（超出丢最早的）", () => {
    const store = new BrowserStore(temp());
    for (let i = 0; i < 15; i += 1) store.addShortcut("https://s" + i + ".example", "S" + i);
    const list = store.snapshot().shortcuts;
    expect(list).toHaveLength(12);
    expect(list[list.length - 1]?.title).toBe("S14");
  });
});
