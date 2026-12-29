/**
 * Agent 覆盖指针（应用级窗口）：懒创建、几何贴网页、光标/高亮/涟漪/键盘提示、空闲隐藏。
 * 纯逻辑 + 假窗口，不依赖 electron。
 */
import { describe, expect, it } from "vitest";
import {
  buildPointerHtml,
  createAgentPointerWindow,
  type PointerWindowLike,
} from "../../packages/shell/src/main/agentPointerWindow.ts";

interface FakeWindow extends PointerWindowLike {
  bounds: { x: number; y: number; width: number; height: number } | null;
  shown: boolean;
  hidden: boolean;
  ignored: boolean;
  scripts: string[];
  alwaysOnTopCalls: Array<[boolean, string | undefined]>;
  topMoves: number;
}

function makeFakeWindow(): FakeWindow {
  const win: FakeWindow = {
    bounds: null,
    shown: false,
    hidden: false,
    ignored: false,
    scripts: [],
    alwaysOnTopCalls: [],
    topMoves: 0,
    setBounds(bounds) {
      win.bounds = bounds;
    },
    loadURL() {
      return Promise.resolve();
    },
    showInactive() {
      win.shown = true;
      win.hidden = false;
    },
    hide() {
      win.hidden = true;
    },
    setIgnoreMouseEvents(ignore) {
      win.ignored = ignore;
    },
    setAlwaysOnTop(flag, level) {
      win.alwaysOnTopCalls.push([flag, level]);
    },
    moveTop() {
      win.topMoves += 1;
    },
    destroy() {},
    webContents: {
      async executeJavaScript(code: string) {
        win.scripts.push(code);
        return true;
      },
    },
  };
  return win;
}

function makeController(exclusiveTopmost = false) {
  const wins: FakeWindow[] = [];
  const timers = new Map<number, () => void>();
  let seq = 0;
  const controller = createAgentPointerWindow({
    createWindow: () => {
      const win = makeFakeWindow();
      wins.push(win);
      return win;
    },
    idleHideMs: 1000,
    exclusiveTopmost,
    setTimeoutFn: (callback) => {
      seq += 1;
      timers.set(seq, callback);
      return seq;
    },
    clearTimeoutFn: (handle) => {
      timers.delete(handle as number);
    },
  });
  return { controller, wins, timers };
}

/** 等 loadURL / 串行 executeJavaScript 链跑完。 */
async function settle(): Promise<void> {
  await new Promise<void>((resolve) => setTimeout(resolve, 0));
}

describe("覆盖指针 · 文档与素材", () => {
  it("HTML 内联用户提供的箭头 SVG，并提供 __lsPointer 入口", () => {
    const html = decodeURIComponent(buildPointerHtml().replace("data:text/html;charset=utf-8,", ""));
    expect(html).toContain("__lsPointer");
    expect(html).toContain("M146.928 122.768");
    expect(html).toContain("#cursor");
    expect(html).toContain("border-radius:999px");
    // 平滑移动：按距离缓动（requestAnimationFrame），而不是 CSS 瞬移/闪烁
    expect(html).toContain("requestAnimationFrame");
    expect(html).toContain("glideTo");
    expect(html).toContain("eased");
  });
});

describe("覆盖指针 · 生命周期", () => {
  it("setArea 不创建窗口（懒）；第一次动作才创建并贴住网页矩形", async () => {
    const { controller, wins } = makeController();
    controller.setArea({ x: 10, y: 20, width: 300, height: 200 });
    expect(wins.length).toBe(0);

    controller.moveTo(140, 90);
    await settle();
    expect(wins.length).toBe(1);
    expect(wins[0].bounds).toEqual({ x: 10, y: 20, width: 300, height: 200 });
    expect(wins[0].shown).toBe(true);
    expect(wins[0].ignored).toBe(true);
    const last = wins[0].scripts[wins[0].scripts.length - 1];
    expect(last).toContain("__lsPointer");
    expect(last).toContain('"x":140');
    expect(last).toContain('"y":90');
  });

  it("点击产生涟漪序号、键盘提示带文案；地址变更后窗口跟随", async () => {
    const { controller, wins } = makeController();
    controller.setArea({ x: 0, y: 0, width: 200, height: 100 });
    controller.moveTo(50, 40);
    await settle();
    controller.click(50, 40);
    await settle();
    const clickScript = wins[0].scripts[wins[0].scripts.length - 1];
    expect(clickScript).toContain('"ripple":1');

    controller.chip("⌨ Enter");
    await settle();
    expect(wins[0].scripts[wins[0].scripts.length - 1]).toContain("⌨ Enter");

    controller.setArea({ x: 40, y: 60, width: 400, height: 300 });
    expect(wins[0].bounds).toEqual({ x: 40, y: 60, width: 400, height: 300 });
  });

  it("hold(true) 常驻：不自动隐藏，页面稍后才出现也立刻显示；hold(false) 恢复空闲隐藏", async () => {
    const { controller, wins, timers } = makeController();
    controller.hold(true); // 此时还没有页面几何：不建窗口
    expect(wins.length).toBe(0);
    controller.setArea({ x: 0, y: 0, width: 200, height: 100 });
    await settle();
    expect(wins.length).toBe(1);
    expect(wins[0].hidden).toBe(false);
    expect(timers.size).toBe(0); // 常驻期间不排空闲隐藏
    controller.hold(false);
    const pending = [...timers.values()];
    expect(pending.length).toBeGreaterThan(0);
    pending[pending.length - 1]();
    expect(wins[0].hidden).toBe(true);
  });

  it("空闲计时到点隐藏；setArea(null) 立即隐藏", async () => {
    const { controller, wins, timers } = makeController();
    controller.setArea({ x: 0, y: 0, width: 200, height: 100 });
    controller.moveTo(30, 30);
    await settle();
    const pending = [...timers.values()];
    expect(pending.length).toBeGreaterThan(0);
    pending[pending.length - 1]();
    expect(wins[0].hidden).toBe(true);

    controller.setArea(null);
    expect(wins[0].hidden).toBe(true);
  });

  it("外部 Windows 窗口覆盖层使用更高置顶带，避免被 TopMost 目标窗口压住", async () => {
    const { controller, wins } = makeController(true);
    controller.hold(true);
    controller.setArea({ x: 10, y: 20, width: 300, height: 200 });
    await settle();
    expect(wins[0].alwaysOnTopCalls).toContainEqual([true, "screen-saver"]);
    expect(wins[0].topMoves).toBeGreaterThanOrEqual(1);
  });

  it("settle 等待覆盖层完成当前位移后才放行输入", async () => {
    const { controller, wins } = makeController();
    controller.setArea({ x: 0, y: 0, width: 300, height: 200 });
    controller.moveTo(80, 60);
    await settle();
    let releaseMotion!: () => void;
    wins[0].webContents.executeJavaScript = (code: string) => {
      if (code.includes("__lsPointerSettled")) {
        return new Promise((resolve) => {
          releaseMotion = () => resolve(true);
        });
      }
      wins[0].scripts.push(code);
      return Promise.resolve(true);
    };
    controller.moveTo(180, 120);
    controller.highlight({ x: 140, y: 90, width: 80, height: 40 });
    let done = false;
    const pending = controller.settle!().then(() => {
      done = true;
    });
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(done).toBe(false);
    releaseMotion();
    await pending;
    expect(done).toBe(true);
  });
});
