import { describe, expect, it } from "vitest";
import {
  createBrowserControlBridge,
  lockPage,
} from "../../packages/shell/src/main/browserControlBridge.ts";
import {
  ScreenTakeoverController,
  type ActivityProbe,
} from "../../packages/shell/src/main/screen/takeover.ts";

class FakeProbe implements ActivityProbe {
  available = true;
  starts = 0;
  stops = 0;
  listener: ((kind: "mouse" | "keyboard" | "wheel") => void) | null = null;

  start(listener: (kind: "mouse" | "keyboard" | "wheel") => void): boolean {
    if (!this.available) return false;
    this.starts += 1;
    this.listener = listener;
    return true;
  }

  stop(): void {
    this.stops += 1;
    this.listener = null;
  }

  emit(kind: "mouse" | "keyboard" | "wheel" = "mouse"): void {
    this.listener?.(kind);
  }
}

describe("屏幕模式让权与接管", () => {
  it("屏幕让权模式不拦人，普通模式保持旧锁", () => {
    expect([lockPage(true, true), lockPage(true, false), lockPage(false, false)]).toEqual([
      false,
      true,
      false,
    ]);
  });

  it("浏览器控制桥在屏幕 agent 模式不再上传统页面锁", () => {
    const locks: Array<{ locked: boolean }> = [];
    const bridge = createBrowserControlBridge({
      lock: (_sid, locked) => {
        locks.push({ locked });
      },
      screenMode: (sid) => sid === "screen-session",
    });
    bridge.acquire("normal-session");
    bridge.acquire("screen-session");
    expect(locks).toEqual([{ locked: true }, { locked: false }]);
  });

  it("物理输入活动先撤销运行并释放输入，重复活动不会二次接管", () => {
    const probe = new FakeProbe();
    const events: string[] = [];
    const takeover = new ScreenTakeoverController(probe);
    expect(takeover.start(() => {
      events.push("release-input");
      events.push("takeover");
    })).toBe(true);
    probe.emit("keyboard");
    probe.emit("mouse");
    expect(events).toEqual(["release-input", "takeover"]);
    expect(probe.stops).toBe(1);
    expect(takeover.active).toBe(false);
  });

  it("探针不可用时禁止真实输入；signal 中止会停止探针", () => {
    const unavailable = new FakeProbe();
    unavailable.available = false;
    expect(new ScreenTakeoverController(unavailable).start(() => undefined)).toBe(false);

    const probe = new FakeProbe();
    const controller = new AbortController();
    const takeover = new ScreenTakeoverController(probe);
    expect(takeover.start(() => undefined, controller.signal)).toBe(true);
    controller.abort();
    expect(takeover.active).toBe(false);
    expect(probe.stops).toBe(1);
  });
});
