/**
 * 两处用户报障的守卫：
 *   ① 竖条呼吸灯没和会话标题对齐（灯贴在头像右上角，比标题高约 6px）；
 *   ② 流式吐字太快时自动跟随会跟丢（闲窗口停表 + 抓不到原地改字）。
 */
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { shouldIdleFollow } from "../../packages/ui/src/scrollFollow.js";

const ROOT = path.resolve(__dirname, "../..");
const read = (rel: string): string => fs.readFileSync(path.join(ROOT, rel), "utf8");

describe("自动跟随：生成中不许停表", () => {
  it("busy 时即使高度稳定也不停", () => {
    // 同一行内加字不会改变 scrollHeight，固定闲窗口会把循环停掉 → 换行时已经被甩开
    expect(shouldIdleFollow({ busy: true, stableFrames: 999, idleFrames: 20 })).toBe(false);
  });

  it("空闲足够久才停", () => {
    expect(shouldIdleFollow({ busy: false, stableFrames: 19, idleFrames: 20 })).toBe(false);
    expect(shouldIdleFollow({ busy: false, stableFrames: 20, idleFrames: 20 })).toBe(true);
  });

  it("MessageList 会在消息变化时主动补一脚", () => {
    const source = read("packages/ui/src/MessageList.tsx");
    // 数组长度不变时（流式改字）原来的 [messages.length] 依赖根本不会跑
    expect(source).toContain("kickFollowRef");
    expect(source).toContain("}, [messages, busy]);");
    expect(source).toContain("busyRef");
  });
});

describe("竖条呼吸灯与标题对齐", () => {
  it("灯垂直居中（不再贴在头像右上角）", () => {
    const css = read("packages/ui/index.html");
    const block = css.slice(css.indexOf(".rail-run-dot {"), css.indexOf(".rail-run-dot {") + 400);
    expect(block).toContain("top: 50%");
    expect(block).toContain("translateY(-50%)");
    // 旧的 top:3px 会让灯心比同一行的标题高 6px
    expect(block).not.toContain("top: 3px");
  });
});
