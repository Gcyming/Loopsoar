import { describe, expect, it } from "vitest";
import { InputLedger } from "../../packages/shell/src/main/screen/inputLedger.ts";
import { ScreenAgentInput } from "../../packages/shell/src/main/screen/browserInput.ts";
import type { AgentInputHost, AgentInputTab } from "../../packages/shell/src/main/agentInput.ts";

describe("屏幕输入资源账本", () => {
  it("按逆序释放并按动作隔离，重复释放幂等", async () => {
    const order: string[] = [];
    const ledger = new InputLedger();
    const token = Symbol("action");
    ledger.hold(token, "key:A", () => order.push("A"));
    ledger.hold(token, "button:left", () => order.push("button"));
    await ledger.release(token);
    await ledger.release(token);
    expect(order).toEqual(["button", "A"]);
  });
});

function fakeInput(options: { visible?: boolean; onEvent?: (event: Record<string, unknown>) => void } = {}) {
  const events: Array<Record<string, unknown>> = [];
  const inserted: string[] = [];
  const scripts: string[] = [];
  const entry: AgentInputTab = {
    view: {
      webContents: {
        isDestroyed: () => false,
        sendInputEvent: (event: Record<string, unknown>) => {
          events.push(event);
          options.onEvent?.(event);
        },
        insertText: (text: string) => {
          inserted.push(text);
        },
      },
    },
    adapter: {
      executeJs: async (script) => {
        scripts.push(script);
        return { ok: true, selected: "CN" };
      },
    },
    lastVisible: options.visible ?? true,
  };
  const host: AgentInputHost = {
    activeSessionId: () => "sess-1",
    resolve: () => ["tab-1", entry],
    zoom: () => 1.25,
    owns: () => true,
  };
  return { entry, events, inserted, scripts, host };
}

describe("浏览器屏幕真实输入驱动", () => {
  it("坐标只量化一次，点击/组合键发送真实输入并保持修饰键顺序", async () => {
    const fake = fakeInput();
    const input = new ScreenAgentInput({
      host: fake.host,
      sessionId: "sess-1",
      tabId: "tab-1",
      stillValid: () => true,
      signal: new AbortController().signal,
    });
    await expect(input.click({ x: 10, y: 20 }, "right", 1)).resolves.toBe(true);
    expect(fake.events[0]).toMatchObject({ type: "mouseMove", x: 13, y: 25 });
    expect(fake.events[1]).toMatchObject({ type: "mouseDown", button: "right" });
    expect(fake.events[2]).toMatchObject({ type: "mouseUp", button: "right" });

    fake.events.length = 0;
    await expect(input.press(["Ctrl", "v"])).resolves.toBe(true);
    expect(fake.events[0]).toMatchObject({ type: "keyDown", keyCode: "v", modifiers: ["control"] });
    expect(fake.events.at(-1)).toMatchObject({ type: "keyUp", keyCode: "v", modifiers: ["control"] });

    fake.events.length = 0;
    await expect(input.scroll({ x: 10, y: 20 }, 0, 2)).resolves.toBe(true);
    expect(fake.events.filter((event) => event.type === "mouseWheel")).toHaveLength(2);
    expect(fake.events.filter((event) => event.type === "mouseWheel")).toEqual([
      expect.objectContaining({ deltaY: -120, wheelTicksY: -1 }),
      expect.objectContaining({ deltaY: -120, wheelTicksY: -1 }),
    ]);
    expect(fake.events[0]).toMatchObject({ type: "mouseMove", x: 13, y: 25 });
  });

  it("append 不清空，replace 才全选删除；中文走 insertText 并在每段前复核", async () => {
    const append = fakeInput();
    const appendInput = new ScreenAgentInput({
      host: append.host,
      sessionId: "sess-1",
      tabId: "tab-1",
      stillValid: () => true,
      signal: new AbortController().signal,
    });
    await appendInput.type("中文，Loopsoar 2026", "append");
    expect(append.inserted).toEqual(["中文，Loopsoar 2026"]);
    expect(append.events.some((event) =>
      event.type === "keyDown" && (event.keyCode === "A" || event.keyCode === "Backspace")
    )).toBe(false);

    const replace = fakeInput();
    const replaceInput = new ScreenAgentInput({
      host: replace.host,
      sessionId: "sess-1",
      tabId: "tab-1",
      stillValid: () => true,
      signal: new AbortController().signal,
    });
    await replaceInput.type("x", "replace");
    expect(replace.events.slice(0, 4).map((event) => `${event.type}:${event.keyCode}`)).toEqual([
      "keyDown:A",
      "keyUp:A",
      "keyDown:Backspace",
      "keyUp:Backspace",
    ]);
  });

  it("隐藏视图零发送；拖拽中断仍释放原按钮且返回可判定中断", async () => {
    const hidden = fakeInput({ visible: false });
    const hiddenInput = new ScreenAgentInput({
      host: hidden.host,
      sessionId: "sess-1",
      tabId: "tab-1",
      stillValid: () => true,
      signal: new AbortController().signal,
    });
    await expect(hiddenInput.move({ x: 1, y: 1 })).rejects.toThrow("INPUT_TARGET_UNAVAILABLE");
    expect(hidden.events).toEqual([]);

    let valid = true;
    const dragging = fakeInput({
      onEvent: (event) => {
        if (event.type === "mouseDown") valid = false;
      },
    });
    const dragInput = new ScreenAgentInput({
      host: dragging.host,
      sessionId: "sess-1",
      tabId: "tab-1",
      stillValid: () => valid,
      signal: new AbortController().signal,
    });
    await expect(dragInput.drag({ x: 10, y: 10 }, { x: 80, y: 20 })).rejects.toThrow("INPUT_INTERRUPTED");
    expect(dragging.events).toEqual(expect.arrayContaining([
      expect.objectContaining({ type: "mouseDown", button: "left" }),
      expect.objectContaining({ type: "mouseUp", button: "left" }),
    ]));
  });

  it("按键按下后失效仍清理 keyUp，不吞掉清理责任", async () => {
    let valid = true;
    const fake = fakeInput({
      onEvent: (event) => {
        if (event.type === "keyDown") valid = false;
      },
    });
    const input = new ScreenAgentInput({
      host: fake.host,
      sessionId: "sess-1",
      tabId: "tab-1",
      stillValid: () => valid,
      signal: new AbortController().signal,
    });
    await expect(input.press(["Enter"])).rejects.toThrow("INPUT_INTERRUPTED");
    expect(fake.events.at(-1)).toMatchObject({ type: "keyUp", keyCode: "Enter" });
  });
});
