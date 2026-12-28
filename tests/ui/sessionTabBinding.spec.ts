/**
 * 标签 ↔ 会话关系必须来自主进程持久化的 TabState.sessionId。
 *
 * 旧实现把关系只放在 React ref 的 Map 里：重启即丢、切标签只能猜。
 * 新契约：
 *   · 有 sessionId 的标签 → 恢复该会话；
 *   · 无 sessionId 的已知空白/网页标签 → 草稿态（空会话），绝不复用上一个标签的会话；
 *   · 标签列表还没到时 → unknown，不抢跑清空当前会话。
 */
import { describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";
import {
  inputDraftKey,
  resolveActiveTabSession,
  tabInputDraftKey,
} from "../../packages/ui/src/tabSessionState.ts";
import { withSessionTabTitles } from "../../packages/ui/src/sessionTabTitles.ts";
import type { TabState } from "../../packages/ui/src/types.ts";

function tab(overrides: Partial<TabState> = {}): TabState {
  return { id: "t1", title: "新标签页", url: "", active: true, ...overrides } as TabState;
}

describe("resolveActiveTabSession", () => {
  it("标签已持久化会话归属时恢复该会话", () => {
    expect(resolveActiveTabSession(tab({ sessionId: "s1" }))).toEqual({ kind: "session", sessionId: "s1" });
  });

  it("未绑定会话的空白标签就是独立草稿，不复用上一个标签的会话", () => {
    expect(resolveActiveTabSession(tab())).toEqual({ kind: "draft" });
  });

  it("未绑定会话的已导航网页标签同样属于它自己的草稿", () => {
    expect(resolveActiveTabSession(tab({ url: "https://example.com/", title: "Example" }))).toEqual({ kind: "draft" });
  });

  it("标签快照尚未到齐（null）时保持未知，不抢跑清空当前会话", () => {
    expect(resolveActiveTabSession(null)).toEqual({ kind: "unknown" });
  });
});

describe("持久化绑定 → 标签名", () => {
  const sessions = [{ id: "s1", title: "编辑会话A" }] as never;

  it("空白标签带 sessionId 时显示对应会话名", () => {
    const out = withSessionTabTitles(
      [tab({ sessionId: "s1" })],
      (item) => item.sessionId,
      (sessionId) => (sessions as { id: string; title: string }[]).find((item) => item.id === sessionId)?.title,
    );
    expect(out[0]!.title).toBe("编辑会话A");
  });

  it("没有绑定（仍是草稿）时保留「新标签页」", () => {
    const out = withSessionTabTitles([tab()], (item) => item.sessionId, () => "编辑会话A");
    expect(out[0]!.title).toBe("新标签页");
  });

  it("已经有 URL 的网页标签不被会话名顶掉（网页标题是权威显示名）", () => {
    const out = withSessionTabTitles(
      [tab({ url: "https://example.com/", title: "Example Domain", sessionId: "s1" })],
      (item) => item.sessionId,
      () => "编辑会话A",
    );
    expect(out[0]!.title).toBe("Example Domain");
  });
});

describe("输入草稿隔离与跨标签组状态", () => {
  const root = path.resolve(__dirname, "../..");
  const read = (file: string): string => fs.readFileSync(path.join(root, file), "utf8");

  it("已有会话按 sessionId 存草稿；未建会话的标签按 tabId 隔离", () => {
    expect(inputDraftKey("s1", "tab-1")).toBe("s1");
    expect(inputDraftKey("", "tab-1")).toBe("tab:tab-1");
    expect(inputDraftKey(null, null)).toBeNull();
    expect(tabInputDraftKey("tab-9")).toBe("tab:tab-9");
  });

  it("缓存会话的标签切换仍同步主进程当前会话，并恢复各自输入草稿", () => {
    const hook = read("packages/ui/src/useActiveTabSessionRestore.ts");
    expect(hook).toContain("api.chat.switchSession({ sessionId })");
    expect(hook).toContain("draftRef.current.set(previousDraftKey, inputRef.current)");
    expect(hook).toContain("setInput(draftRef.current.get(sessionId) ?? \"\")");
    expect(hook).toContain("draftRef.current.get(tabInputDraftKey(activeTabId)) ?? \"\"");
    const app = read("packages/ui/src/App.tsx");
    expect(app).toContain("inputRef, draftRef, skipDraftPersistRef, writeSessionMessages");
    expect(app).toContain("activeTabId,");
    expect(app).toContain("if (!options?.keepTargetTabMode && activeTab?.sessionId)");
    expect(app).toContain("sessionId: null");
  });

  it("管理页标签映射不按当前可见标签组裁剪，进入任务工作区后切回来仍保留", () => {
    const hook = read("packages/ui/src/useChromePageTabs.ts");
    expect(hook).not.toContain("const ids = new Set(tabs.map((tab) => tab.id))");
    expect(hook).toContain("tabs 只代表当前可见标签组");
    expect(hook).toContain("openingRef.current.get(kind)");
  });
});
