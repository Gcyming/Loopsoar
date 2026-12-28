/**
 * 新建标签页回归：工具栏「+」、Ctrl+T 与网页内快捷键都走 newTab。
 * 用户主动新建时必须每次新增；结束任务/工作区的收尾仍可复用已有空白页。
 */
import { describe, expect, it } from "vitest";
import * as fs from "node:fs";
import * as path from "node:path";

const ROOT = process.cwd();
const read = (rel: string): string => fs.readFileSync(path.join(ROOT, rel), "utf8");

describe("新建标签页 · 主动新建每次都新增标签", () => {
  it("newTab 向会话草稿层传递强制新增标记", () => {
    const hook = read(path.join("packages", "ui", "src", "useBrowserTabs.ts"));
    expect(hook).toMatch(/createFreshSessionRef\.current\?\.\(\{ newBlankTab: true, forceNewTab: true \}\)/);
  });

  it("forceNewTab 跳过空白页复用并直接调用 browser.newTab", () => {
    const app = read(path.join("packages", "ui", "src", "App.tsx"));
    const start = app.indexOf("if (options?.newBlankTab) {");
    const end = app.indexOf("} else if (tabs.tabs.length === 0) {");
    expect(start).toBeGreaterThan(-1);
    expect(end).toBeGreaterThan(start);
    const branch = app.slice(start, end);
    expect(branch).toContain(
      "const blank = options.forceNewTab ? undefined : tabs.tabs.find((tab) => !tab.url && !tab.sessionId && tab.agentBound !== true);",
    );
    expect(branch).toContain("if (blank) await api.browser.selectTab({ tabId: blank.id });");
    expect(branch).toContain("else await api.browser.newTab({});");
  });

  it("关闭任务组优先回到已有用户标签，只有用户组为空时才补一个普通空白页", () => {
    const hook = read(path.join("packages", "ui", "src", "useBrowserTabs.ts"));
    const start = hook.indexOf("const closeAgentWorkspace = useCallback");
    const end = hook.indexOf("const exitAgentWorkspace = useCallback", start);
    const body = hook.slice(start, end);
    expect(body).toContain("await api.browser.endTask({ sessionId })");
    expect(body).toContain("if (result.tabs.length === 0)");
    expect(body).toContain("await api.browser.newTab({})");
    expect(body).not.toContain("createFreshSessionRef");
    // 退出工作区仍复用空白页；只有上面关闭任务组的空组兜底会主动补普通标签。
    expect(hook.match(/createFreshSessionRef\.current\?\.\(\{ newBlankTab: true \}\)/g)).toHaveLength(1);
  });
});
