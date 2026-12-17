/**
 * 托盘关闭行为：点窗口关闭不能杀应用，只能隐藏。
 *
 * 这组断言直接对应用户反馈「一点击关闭就没了」：
 *   · 托盘可用 + 策略 tray → close 被 preventDefault 且窗口 hide，进程继续；
 *   · 窗口控制在 tray 模式下不做「800ms 强制销毁」兜底（那会把隐藏变成退出）；
 *   · 托盘不可用（图标缺失）时允许正常关闭，避免留下没有窗口也没有托盘的幽灵进程。
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createWindowControls, type ControlledWindow } from "../../packages/shell/src/main/windowControls.ts";

const fakeWindow = (): ControlledWindow & { destroyed: boolean } => {
  const win = {
    destroyed: false,
    minimize: vi.fn(),
    maximize: vi.fn(),
    unmaximize: vi.fn(),
    isMaximized: () => false,
    isFocused: () => true,
    isDestroyed: () => win.destroyed,
    close: vi.fn(() => {
      // 真实 Electron：close 会触发 close 事件；托盘策略里被 preventDefault 后窗口仍然存在。
    }),
    destroy: vi.fn(() => {
      win.destroyed = true;
    }),
  };
  return win;
};

describe("窗口关闭控制", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  it("托盘模式下不做强制销毁兜底（隐藏不能变成退出）", () => {
    const win = fakeWindow();
    const controls = createWindowControls({ getWindow: () => win, getCloseBehavior: () => "tray" });
    controls.close();
    expect(win.close).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(2000);
    expect(win.destroy).not.toHaveBeenCalled();
    expect(win.destroyed).toBe(false);
  });

  it("退出模式下保留强制销毁兜底（避免点了关闭没反应）", () => {
    const win = fakeWindow();
    const controls = createWindowControls({ getWindow: () => win, getCloseBehavior: () => "quit" });
    controls.close();
    vi.advanceTimersByTime(1000);
    expect(win.destroy).toHaveBeenCalledTimes(1);
  });

  it("close 抛错时直接销毁（不能留下卡死的窗口）", () => {
    const win = fakeWindow();
    win.close = vi.fn(() => {
      throw new Error("boom");
    });
    const controls = createWindowControls({ getWindow: () => win, getCloseBehavior: () => "tray", onWarn: () => {} });
    controls.close();
    expect(win.destroy).toHaveBeenCalledTimes(1);
  });

  it("窗口已销毁 / 不存在时静默返回（渲染层可能比窗口晚一步）", () => {
    const controls = createWindowControls({ getWindow: () => null, getCloseBehavior: () => "tray" });
    expect(() => controls.close()).not.toThrow();
    expect(controls.isMaximized()).toBe(false);
  });
});
