/**
 * Vibecoding 会话页的两个用户入口回归（m12181）：
 *   ① 权限放行等级可调（四档胶囊，与 Composer 共用同一套数据/文案）；
 *   ② 运行中可插话/排队（Enter 或排队按钮入队，队列在轮次结束后自动续发）。
 */
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = path.resolve(__dirname, "../..");
const read = (rel: string): string => fs.readFileSync(path.join(ROOT, rel), "utf8");

describe("Vibecoding 权限胶囊", () => {
  it("会话页把权限摘要与回调透传给控制条", () => {
    const chat = read("packages/ui/src/StartPageChat.tsx");
    expect(chat).toContain("permSummary={permSummary}");
    expect(chat).toContain("onPermissionChange={onPermissionChange}");
    expect(chat).toContain("permissionLabel={permissionLabel}");
  });

  it("控制条渲染四档权限胶囊并保存所选模式", () => {
    const controls = read("packages/ui/src/VibeControls.tsx");
    expect(controls).toContain("function VibePermissionChip");
    expect(controls).toContain('data-testid="vibe-permission-chip"');
    expect(controls).toContain("PERMISSION_MODE_META.map");
    expect(controls).toContain("applyPermissionMode(permSummary.permissions, item.mode)");
  });

  it("权限变更落库后重新读取快照", () => {
    const app = read("packages/ui/src/App.tsx");
    expect(app).toContain("setPermissions(next.permissions)");
    expect(app).toContain("getPermissions()");
    expect(app).toContain("setPermSummary(r)");
  });
});

describe("Vibecoding 运行中排队/插话", () => {
  it("会话页运行中渲染排队发送按钮，Enter 也走同一条 onSend", () => {
    const chat = read("packages/ui/src/StartPageChat.tsx");
    expect(chat).toContain('data-testid="vibe-queue-send"');
    expect(chat).toContain("if (draft.trim()) onSend();");
  });

  it("发送时 busy 走 queueSteer 入队而不是丢弃", () => {
    const actions = read("packages/ui/src/useChatActions.ts");
    expect(actions).toContain("if (busy)");
    expect(actions).toContain("queueSteer(text)");
  });
});
