import { afterEach, describe, expect, it, vi } from "vitest";
import { FrameHub, Latest } from "../../packages/shell/src/main/screen/frameHub.ts";
import {
  maskSurface,
  nativeBitmapBytes,
  normalizeRgba,
  type RawBitmap,
  type RgbaSurface,
} from "../../packages/shell/src/main/screen/mask.ts";
import { ChangeGate } from "../../packages/shell/src/main/screen/changeGate.ts";
import {
  BrowserSurface,
  ScreenFramePipeline,
  WorkerScreenFramePipeline,
  createScreenFrameHub,
  type BrowserSurfaceState,
  type CaptureViewLike,
} from "../../packages/shell/src/main/screen/browserSurface.ts";
import {
  BrowserHost,
  type BrowserHostDeps,
  type HostView,
} from "../../packages/shell/src/main/browserHost.ts";
import type { ScreenViewBinding } from "../../packages/shell/src/main/screen/browserSurface.ts";

function solidSurface(width: number, height: number, value: number): RgbaSurface {
  return normalizeRgba({
    width,
    height,
    stride: width * 4,
    order: "rgba",
    data: new Uint8Array(width * height * 4).fill(value),
  });
}

function fillRect(
  surface: RgbaSurface,
  rect: { x: number; y: number; w: number; h: number },
  rgb: readonly [number, number, number],
): void {
  for (let y = rect.y; y < rect.y + rect.h; y += 1) {
    for (let x = rect.x; x < rect.x + rect.w; x += 1) {
      const offset = (y * surface.width + x) * 4;
      surface.data[offset] = rgb[0];
      surface.data[offset + 1] = rgb[1];
      surface.data[offset + 2] = rgb[2];
      surface.data[offset + 3] = 255;
    }
  }
}

describe("屏幕帧槽", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("慢消费者只读到新帧，覆盖旧帧时立即释放旧所有权", () => {
    const freed: number[] = [];
    const latest = new Latest<number>((value) => freed.push(value));
    latest.put(1);
    latest.put(2);
    expect(latest.take()).toBe(2);
    expect(latest.take()).toBeUndefined();
    expect(freed).toEqual([1]);
  });

  it("FrameHub 单飞抓取，繁忙时把 50 次唤醒合并成至多一个后续抓取", async () => {
    vi.useFakeTimers();
    const pending: Array<(value: string | null) => void> = [];
    const released: string[] = [];
    let captures = 0;
    let inFlight = 0;
    let maxInFlight = 0;
    const hub = new FrameHub<string>({
      capture: () => {
        captures += 1;
        inFlight += 1;
        maxInFlight = Math.max(maxInFlight, inFlight);
        return new Promise((resolve) => {
          pending.push((value) => {
            inFlight -= 1;
            resolve(value);
          });
        });
      },
      release: (value) => released.push(value),
      cadence: () => 60_000,
    });
    const controller = new AbortController();
    hub.start(controller.signal);
    expect(captures).toBe(1);
    for (let i = 0; i < 50; i += 1) hub.wake();
    expect(captures).toBe(1);

    pending.shift()?.("first");
    await vi.advanceTimersByTimeAsync(0);
    expect(captures).toBe(2);
    expect(maxInFlight).toBe(1);

    pending.shift()?.("second");
    await vi.advanceTimersByTimeAsync(0);
    hub.wake();
    await vi.advanceTimersByTimeAsync(0);
    pending.shift()?.("third");
    await vi.advanceTimersByTimeAsync(0);
    expect(released).toEqual(["first", "second"]);
    expect(hub.take()).toBe("third");
    hub.stop();
  });

  it("停止后清空待消费帧，晚到抓取按旧 epoch 直接释放", async () => {
    vi.useFakeTimers();
    let resolveFirst!: (value: string | null) => void;
    let seenEpoch = 0;
    const released: string[] = [];
    const hub = new FrameHub<string>({
      capture: (epoch) => {
        seenEpoch = epoch;
        return new Promise((resolve) => {
          resolveFirst = resolve;
        });
      },
      release: (value) => released.push(value),
      cadence: () => 100,
    });
    const controller = new AbortController();
    hub.start(controller.signal);
    expect(seenEpoch).toBe(1);
    hub.stop();
    resolveFirst("late-secret");
    await vi.advanceTimersByTimeAsync(0);
    expect(released).toEqual(["late-secret"]);
    expect(hub.take()).toBeUndefined();

    controller.abort();
    expect(hub.running).toBe(false);
  });

  it("停止会释放尚未取走的帧并取消 abort 监听", async () => {
    vi.useFakeTimers();
    const released: string[] = [];
    const hub = new FrameHub<string>({
      capture: async () => "queued",
      release: (value) => released.push(value),
      cadence: () => 100,
    });
    const controller = new AbortController();
    hub.start(controller.signal);
    await vi.advanceTimersByTimeAsync(0);
    hub.stop();
    expect(released).toEqual(["queued"]);
    expect(controller.signal.hasEventListener?.("abort")).not.toBe(true);
  });

  it("FrameHub 在最新槽落到新帧时唤醒消费者取走所有权", async () => {
    vi.useFakeTimers();
    let available = 0;
    const hub = new FrameHub<string>({
      capture: async () => "ready",
      release: () => undefined,
      cadence: () => 500,
      onAvailable: () => {
        available += 1;
      },
    });
    hub.start(new AbortController().signal);
    await vi.advanceTimersByTimeAsync(0);
    expect(available).toBe(1);
    expect(hub.take()).toBe("ready");
    hub.stop();
  });

  it("像素归一化核实通道顺序与 stride，并按行取出现有色通道", () => {
    const raw: RawBitmap = {
      width: 2,
      height: 2,
      stride: 12,
      order: "bgra",
      data: Buffer.from([
        30, 20, 10, 255, 60, 50, 40, 255, 0, 0, 0, 0,
        90, 80, 70, 128, 120, 110, 100, 64, 0, 0, 0, 0,
      ]),
    };
    const surface = normalizeRgba(raw);
    expect(surface.width).toBe(2);
    expect(surface.height).toBe(2);
    expect([...surface.data.subarray(0, 16)]).toEqual([
      10, 20, 30, 255, 40, 50, 60, 255,
      70, 80, 90, 128, 100, 110, 120, 64,
    ]);
    expect(raw.data.every((byte) => byte === 0)).toBe(true);
    surface.release();
    expect(surface.data.every((byte) => byte === 0)).toBe(true);
  });

  it("损坏位图拒绝时也清掉 Electron 临时缓冲中的原始秘密像素", () => {
    const secret = Buffer.from([1, 2, 3, 4, 5, 6, 7]);
    expect(() => normalizeRgba({
      width: 2,
      height: 2,
      stride: 8,
      order: "rgba",
      data: secret,
    })).toThrow("MASK");
    expect(secret.every((byte) => byte === 0)).toBe(true);
  });

  it("编码前按平台原生序还原 BGRA，不修改已遮罩的 RGBA 表面", () => {
    const surface = normalizeRgba({
      width: 2,
      height: 1,
      order: "rgba",
      stride: 8,
      data: Buffer.from([10, 20, 30, 255, 40, 50, 60, 128]),
    });
    expect([...nativeBitmapBytes(surface, "bgra")]).toEqual([
      30, 20, 10, 255, 60, 50, 40, 128,
    ]);
    expect([...surface.data]).toEqual([
      10, 20, 30, 255, 40, 50, 60, 128,
    ]);
    surface.release();
    expect(() => nativeBitmapBytes(surface, "bgra")).toThrow("MASK");
  });

  it("错误遮罩在写入前整体拒绝，正确遮罩扩边并填成不透明实色", () => {
    const surface = normalizeRgba({
      width: 6,
      height: 4,
      stride: 24,
      order: "rgba",
      data: new Uint8Array(6 * 4 * 4).fill(200),
    });
    expect(() => maskSurface(surface, [
      { x: 1, y: 1, w: 2, h: 2 },
      { x: 5, y: 2, w: 2, h: 2 },
    ])).toThrow("MASK");
    expect(surface.data.every((byte) => byte === 200)).toBe(true);

    const masked = maskSurface(surface, [{ x: 2, y: 1, w: 2, h: 2 }], {
      expand: 1,
      fill: [17, 24, 39, 255],
    });
    expect(masked).toEqual([{ x: 1, y: 0, w: 4, h: 4 }]);
    expect([...surface.data.subarray((1 * 6 + 1) * 4, (1 * 6 + 1) * 4 + 4)])
      .toEqual([17, 24, 39, 255]);
    surface.release();
  });

  it("变化门控去重重复帧，但强制刷新优先且心跳只更新本地观察", () => {
    let clock = 0;
    let encodes = 0;
    const gate = new ChangeGate({
      now: () => clock,
      encodeJpeg: () => {
        encodes += 1;
        return new Uint8Array([0xff, 0xd8, 0xff]);
      },
    });
    const surface = solidSurface(64, 36, 100);
    const first = gate.evaluate(surface);
    expect(first).toMatchObject({ emit: true, encode: true, reason: "initial" });
    expect(first.metrics.captureMs).toBe(0);
    expect(first.metrics.resizeMs).toBeGreaterThanOrEqual(0);

    clock = 100;
    expect(gate.evaluate(surface)).toMatchObject({ emit: false, encode: false, reason: "unchanged" });
    expect(encodes).toBe(1);

    clock = 200;
    expect(gate.evaluate(surface, { force: true })).toMatchObject({
      emit: true,
      encode: true,
      reason: "forced",
    });
    expect(encodes).toBe(2);

    clock = 2_200;
    expect(surface.released).toBe(false);
    expect(gate.evaluate(surface)).toMatchObject({
      emit: true,
      encode: false,
      reason: "heartbeat",
    });
    expect(encodes).toBe(2);
    surface.release();
  });

  it("局部阈值能发现很小的复选框变化，同时压住静态低幅闪烁", () => {
    let clock = 0;
    const gate = new ChangeGate({ now: () => clock, encodeJpeg: () => new Uint8Array([1]) });
    const base = solidSurface(320, 180, 100);
    expect(gate.evaluate(base).reason).toBe("initial");

    const flicker = solidSurface(320, 180, 100);
    for (let y = 0; y < flicker.height; y += 1) {
      for (let x = 0; x < flicker.width; x += 1) {
        const value = 99 + ((x + y) & 1);
        const offset = (y * flicker.width + x) * 4;
        flicker.data[offset] = value;
        flicker.data[offset + 1] = value;
        flicker.data[offset + 2] = value;
      }
    }
    clock = 100;
    expect(gate.evaluate(flicker)).toMatchObject({ emit: false, reason: "unchanged" });

    const checked = solidSurface(320, 180, 100);
    fillRect(checked, { x: 20, y: 20, w: 12, h: 12 }, [0, 0, 0]);
    clock = 200;
    const decision = gate.evaluate(checked);
    expect(decision).toMatchObject({ emit: true, encode: true, reason: "changed" });
    expect(decision.thumbnail!.length).toBeLessThanOrEqual(96 * 60);
    expect(decision.metrics.gateMs).toBeGreaterThanOrEqual(0);
    base.release();
    flicker.release();
    checked.release();
  });

  it("黑帧与已释放帧安全拒绝，不产生编码输出", () => {
    let encodes = 0;
    const gate = new ChangeGate({
      now: () => 0,
      encodeJpeg: () => {
        encodes += 1;
        return new Uint8Array([1]);
      },
    });
    const black = solidSurface(32, 18, 0);
    expect(gate.evaluate(black)).toMatchObject({
      emit: false,
      encode: false,
      reason: "black",
    });
    black.release();
    expect(() => gate.evaluate(black)).toThrow("RELEASED");
    expect(encodes).toBe(0);
  });

  it("变化门控只把已经遮罩的像素交给编码器", () => {
    let encoded: Uint8Array | undefined;
    const gate = new ChangeGate({
      now: () => 0,
      encodeJpeg: (surface) => {
        encoded = Uint8Array.from(surface.data);
        return new Uint8Array([1]);
      },
    });
    const surface = solidSurface(40, 20, 65);
    const marker = [83, 69, 67, 82, 69, 84];
    for (let i = 0; i + marker.length <= surface.data.length; i += 4) {
      surface.data.set(marker, i);
    }
    maskSurface(surface, [{ x: 0, y: 0, w: 40, h: 20 }], { expand: 0 });
    expect(gate.evaluate(surface).encode).toBe(true);
    expect(encoded).toBeDefined();
    for (let i = 0; i + marker.length <= encoded!.length; i += 1) {
      expect([...encoded!.subarray(i, i + marker.length)]).not.toEqual(marker);
    }
    surface.release();
  });

  it("交互期间提升到 20 Hz，变化后保持 10 Hz，静止后回到 2 Hz", () => {
    let clock = 1_000;
    const gate = new ChangeGate({ now: () => clock });
    const surface = solidSurface(64, 36, 100);
    const initial = gate.evaluate(surface, { interacting: true });
    expect(initial.nextDelayMs).toBe(50);
    clock += 200;
    expect(gate.nextDelay()).toBe(50);
    clock += 100;
    expect(gate.nextDelay()).toBe(100);
    clock += 2_000;
    expect(gate.nextDelay()).toBe(500);
    surface.release();
  });

  it("BrowserSurface 前后读身份，转换 BGRA 色序并在编码前完成实色遮罩", async () => {
    let stateCalls = 0;
    let semanticClears = 0;
    let bitmapReads = 0;
    const raw = Buffer.from([30, 20, 10, 255, 60, 50, 40, 255]);
    const view: CaptureViewLike = {
      getBounds: () => ({ x: 10, y: 20, width: 2, height: 1 }),
      webContents: {
        id: 41,
        isDestroyed: () => false,
        async capturePage() {
          return {
            getSize: () => ({ width: 2, height: 1 }),
            toBitmap: () => {
              bitmapReads += 1;
              return raw;
            },
          };
        },
      },
    };
    const surface = new BrowserSurface({
      binding: { sessionId: "s1", tabId: "tab-7", contentsId: 41, view },
      pixelOrder: "bgra",
      maskExpandPx: 0,
      now: () => 123,
      state: (): BrowserSurfaceState => {
        stateCalls += 1;
        return {
          attached: true,
          visible: true,
          navigating: false,
          bounds: { x: 10, y: 20, width: 2, height: 1 },
          nav: 3,
          refs: 9,
          maskVersion: 5,
          dpr: 1,
          masks: {
            rects: [{ x: 1, y: 0, w: 1, h: 1 }],
            clear: () => {
              semanticClears += 1;
            },
          },
        };
      },
    });
    const frame = await surface.capture(7);
    expect(frame).not.toBeNull();
    expect(stateCalls).toBe(2);
    expect(semanticClears).toBe(2);
    expect(bitmapReads).toBe(1);
    expect(raw.every((byte) => byte === 0)).toBe(true);
    expect([...frame!.image.data]).toEqual([
      10, 20, 30, 255,
      17, 24, 39, 255,
    ]);
    expect(frame!.projection).toEqual({
      content: { x: 0, y: 0, w: 2, h: 1 },
      source: { x: 0, y: 0, w: 2, h: 1 },
      unit: "css",
    });
    expect(frame!.identity).toEqual({
      sessionId: "s1",
      tabId: "tab-7",
      contentsId: 41,
      nav: 3,
      refs: 9,
    });
    frame!.release();
    expect(frame!.image.data.every((byte) => byte === 0)).toBe(true);
    frame!.release();
  });

  it("BrowserSurface 在后置身份变化时不读取像素，并清除两侧临时语义", async () => {
    let stateCalls = 0;
    let clears = 0;
    let captureCalls = 0;
    let bitmapReads = 0;
    const view: CaptureViewLike = {
      webContents: {
        id: 9,
        capturePage: async () => {
          captureCalls += 1;
          return {
            getSize: () => ({ width: 8, height: 8 }),
            toBitmap: () => {
              bitmapReads += 1;
              return new Uint8Array(8 * 8 * 4);
            },
          };
        },
      },
    };
    const surface = new BrowserSurface({
      binding: { sessionId: "s", tabId: "tab", contentsId: 9, view },
      pixelOrder: "rgba",
      state: () => {
        stateCalls += 1;
        return {
          attached: true,
          visible: true,
          navigating: false,
          bounds: { x: 0, y: 0, width: 8, height: 8 },
          nav: stateCalls === 1 ? 1 : 2,
          refs: 1,
          maskVersion: 1,
          dpr: 1,
          masks: {
            rects: [],
            clear: () => {
              clears += 1;
            },
          },
        };
      },
    });
    expect(await surface.capture(1)).toBeNull();
    expect(captureCalls).toBe(1);
    expect(bitmapReads).toBe(0);
    expect(clears).toBe(2);
  });

  it("BrowserSurface 隐藏、销毁、错主或正在导航时零输出", async () => {
    for (const variant of ["hidden", "destroyed", "owner", "navigating"] as const) {
      let captures = 0;
      const view: CaptureViewLike = {
        webContents: {
          id: variant === "owner" ? 99 : 12,
          isDestroyed: () => variant === "destroyed",
          capturePage: async () => {
            captures += 1;
            return { getSize: () => ({ width: 2, height: 2 }), toBitmap: () => new Uint8Array(16) };
          },
        },
      };
      const surface = new BrowserSurface({
        binding: { sessionId: "s", tabId: "t", contentsId: 12, view },
        state: () => ({
          attached: true,
          visible: variant !== "hidden",
          navigating: variant === "navigating",
          bounds: { x: 0, y: 0, width: 2, height: 2 },
          nav: 1,
          refs: 1,
          maskVersion: 1,
          dpr: 1,
          masks: { rects: [], clear: () => undefined },
        }),
      });
      expect(await surface.capture(1)).toBeNull();
      expect(captures).toBe(0);
    }
  });

  it("BrowserSurface 在错位遮罩、真实像素尺寸不符和损坏缓冲时拒绝整帧", async () => {
    const makeView = (width: number, height: number, bytes?: Uint8Array): CaptureViewLike => ({
      webContents: {
        id: 4,
        capturePage: async () => ({
          getSize: () => ({ width, height }),
          toBitmap: () => bytes ?? new Uint8Array(width * height * 4),
        }),
      },
    });
    const state = (rects: { x: number; y: number; w: number; h: number }[], dpr = 1): BrowserSurfaceState => ({
      attached: true,
      visible: true,
      navigating: false,
      bounds: { x: 0, y: 0, width: 2, height: 2 },
      nav: 1,
      refs: 1,
      maskVersion: 1,
      dpr,
      masks: { rects, clear: () => undefined },
    });
    const badMask = new BrowserSurface({
      binding: { sessionId: "s", tabId: "t", contentsId: 4, view: makeView(2, 2) },
      state: () => state([{ x: 1, y: 1, w: 2, h: 2 }]),
    });
    await expect(badMask.capture(1)).rejects.toThrow("MASK");

    const badSize = new BrowserSurface({
      binding: { sessionId: "s", tabId: "t", contentsId: 4, view: makeView(3, 2) },
      state: () => state([], 1),
    });
    await expect(badSize.capture(1)).rejects.toThrow("CAPTURE_SIZE");

    const autoDpr = new BrowserSurface({
      binding: { sessionId: "s", tabId: "t", contentsId: 4, view: makeView(3, 3) },
      state: () => state([], 0),
      pixelOrder: "rgba",
    });
    await expect(autoDpr.capture(1)).resolves.toMatchObject({
      projection: {
        content: { x: 0, y: 0, w: 3, h: 3 },
        source: { x: 0, y: 0, w: 2, h: 2 },
        unit: "css",
      },
    });

    const badBuffer = new BrowserSurface({
      binding: { sessionId: "s", tabId: "t", contentsId: 4, view: makeView(2, 2, new Uint8Array(7)) },
      state: () => state([]),
    });
    await expect(badBuffer.capture(1)).rejects.toThrow("MASK");
  });

  it("整条流水线在 50 次重叠唤醒下保持单飞，且编码输入只来自已遮罩像素", async () => {
    vi.useFakeTimers();
    const marker = [83, 69, 67, 82, 69, 84];
    const pixels = Buffer.alloc(12 * 6 * 4);
    for (let i = 0; i + marker.length <= pixels.length; i += 4) pixels.set(marker, i);
    let resolveCapture!: (image: {
      getSize: () => { width: number; height: number };
      toBitmap: () => Uint8Array;
    }) => void;
    let captures = 0;
    let active = 0;
    let maxActive = 0;
    let visible = true;
    let encodedBuffer: Uint8Array | undefined;
    const view: CaptureViewLike = {
      webContents: {
        id: 77,
        capturePage: () => {
          captures += 1;
          active += 1;
          maxActive = Math.max(maxActive, active);
          return new Promise((resolve) => {
            resolveCapture = (image) => {
              active -= 1;
              resolve(image);
            };
          });
        },
      },
    };
    const state = (): BrowserSurfaceState | null => visible ? {
      attached: true,
      visible: true,
      navigating: false,
      bounds: { x: 0, y: 0, width: 12, height: 6 },
      nav: 1,
      refs: 1,
      maskVersion: 1,
      dpr: 1,
      masks: { rects: [{ x: 0, y: 0, w: 12, h: 6 }], clear: () => undefined },
    } : null;
    const surface = new BrowserSurface({
      binding: { sessionId: "s", tabId: "t", contentsId: 77, view },
      pixelOrder: "rgba",
      maskExpandPx: 0,
      state,
    });
    const gate = new ChangeGate({
      encodeJpeg: (masked) => {
        encodedBuffer = Uint8Array.from(masked.data);
        return new Uint8Array([0xff, 0xd8, 0xff, 0xd9]);
      },
    });
    const pipeline = new ScreenFramePipeline(surface, gate);
    const hub = createScreenFrameHub(pipeline);
    const controller = new AbortController();
    hub.start(controller.signal);
    for (let i = 0; i < 50; i += 1) hub.wake();
    expect(captures).toBe(1);
    expect(maxActive).toBe(1);
    resolveCapture({ getSize: () => ({ width: 12, height: 6 }), toBitmap: () => pixels });
    await vi.advanceTimersByTimeAsync(0);
    expect(maxActive).toBe(1);
    const frame = hub.take();
    expect(frame?.decision.metrics.waitMs).toBeGreaterThanOrEqual(0);
    expect(encodedBuffer).toBeDefined();
    for (let i = 0; i + marker.length <= encodedBuffer!.length; i += 1) {
      expect([...encodedBuffer!.subarray(i, i + marker.length)]).not.toEqual(marker);
    }
    expect([...encodedBuffer!.subarray(0, 4)]).toEqual([17, 24, 39, 255]);
    hub.stop();
    frame?.release();

    visible = false;
    const hiddenHub = createScreenFrameHub(new ScreenFramePipeline(surface, new ChangeGate()));
    hiddenHub.start(new AbortController().signal);
    await vi.advanceTimersByTimeAsync(0);
    expect(hiddenHub.take()).toBeUndefined();
    hiddenHub.stop();
  });

  it("释放门控帧所有权时同时清零内存中的 JPEG，不留下第二份画面", async () => {
    const view: CaptureViewLike = {
      webContents: {
        id: 79,
        capturePage: async () => ({
          getSize: () => ({ width: 8, height: 8 }),
          toBitmap: () => new Uint8Array(8 * 8 * 4).fill(120),
        }),
      },
    };
    const surface = new BrowserSurface({
      binding: { sessionId: "s", tabId: "t", contentsId: 79, view },
      pixelOrder: "rgba",
      state: () => ({
        attached: true,
        visible: true,
        navigating: false,
        bounds: { x: 0, y: 0, width: 8, height: 8 },
        nav: 1,
        refs: 0,
        maskVersion: 1,
        dpr: 1,
        masks: { rects: [], clear: () => undefined },
      }),
    });
    const pipeline = new ScreenFramePipeline(
      surface,
      new ChangeGate({ encodeJpeg: () => new Uint8Array([9, 8, 7, 6]) }),
    );
    const frame = await pipeline.capture(1, 0);
    expect([...frame!.decision.jpeg!]).toEqual([9, 8, 7, 6]);
    frame!.release();
    expect([...frame!.decision.jpeg!]).toEqual([0, 0, 0, 0]);
  });

  it("BrowserHost 只为真实 contents 注册绑定端口，并在关闭或 destroyed 时恰好解绑一次", async () => {
    const registered: ScreenViewBinding[] = [];
    const destroyedHandlers: Array<() => void> = [];
    let disposerCalls = 0;
    const createView = (contentsId?: number): HostView => {
      const view = {
        setBounds() {},
        setVisible() {},
        webContents: {
          ...(contentsId === undefined ? {} : { id: contentsId }),
          async loadURL() {},
          getURL: () => "https://example.com/",
          async capturePage() {
            return { toPNG: () => Buffer.alloc(0) };
          },
          async executeJavaScript() {
            return "";
          },
          on(event: string, callback: (...args: unknown[]) => void) {
            if (event === "destroyed") destroyedHandlers.push(callback);
          },
        },
      };
      return view as unknown as HostView;
    };
    let nextContentsId = 100;
    const deps: BrowserHostDeps = {
      createView: () => createView(nextContentsId++),
      attachView: () => undefined,
      detachView: () => undefined,
      getWindowSize: () => ({ width: 1200, height: 800 }),
      onScreenView: (binding) => {
        registered.push(binding);
        return () => {
          disposerCalls += 1;
        };
      },
    };
    const host = new BrowserHost(deps);
    await host.navigate("https://a.example");
    const firstId = host.listTabs()[0]!.id;
    expect(registered).toHaveLength(1);
    expect(registered[0]).toMatchObject({
      sessionId: "default",
      tabId: firstId,
      contentsId: 100,
    });
    expect(registered[0]!.snapshot?.()).toMatchObject({
      attached: true,
      visible: true,
      navigating: false,
    });
    expect(Object.isFrozen(registered[0])).toBe(true);
    expect(await host.closeTab(firstId)).toBe(true);
    expect(disposerCalls).toBe(1);

    await host.navigate("https://b.example");
    destroyedHandlers[1]?.();
    expect(disposerCalls).toBe(2);
    expect(await host.closeTab(host.listTabs()[0]!.id)).toBe(true);
    expect(disposerCalls).toBe(2);

    const noId = new BrowserHost({
      ...deps,
      createView: () => createView(undefined),
      onScreenView: () => {
        throw new Error("没有 contentsId 不应注册");
      },
    });
    await noId.newTab();
    expect(registered).toHaveLength(2);
  });

  it("像素计算移到有界 worker 后，主线程只转移缓冲并拿回已遮罩帧", async () => {
    const marker = [83, 69, 67, 82, 69, 84];
    const pixels = Buffer.alloc(12 * 6 * 4);
    for (let i = 0; i + marker.length <= pixels.length; i += 4) pixels.set(marker, i);
    let encoded: Uint8Array | undefined;
    const view: CaptureViewLike = {
      webContents: {
        id: 88,
        async capturePage() {
          return {
            getSize: () => ({ width: 12, height: 6 }),
            toBitmap: () => Buffer.from(pixels),
          };
        },
      },
    };
    const surface = new BrowserSurface({
      binding: { sessionId: "s", tabId: "t", contentsId: 88, view },
      pixelOrder: "rgba",
      maskExpandPx: 0,
      state: () => ({
        attached: true,
        visible: true,
        navigating: false,
        bounds: { x: 0, y: 0, width: 12, height: 6 },
        nav: 1,
        refs: 1,
        maskVersion: 1,
        dpr: 1,
        masks: { rects: [{ x: 0, y: 0, w: 12, h: 6 }], clear: () => undefined },
      }),
    });
    const pipeline = new WorkerScreenFramePipeline(surface, {
      encodeJpeg: (masked) => {
        encoded = Uint8Array.from(masked.data);
        return new Uint8Array([0xff, 0xd8, 0xff, 0xd9]);
      },
    });
    const hub = createScreenFrameHub(pipeline);
    const controller = new AbortController();
    try {
      hub.start(controller.signal);
      let frame = hub.take();
      for (let i = 0; i < 200 && !frame; i += 1) {
        await new Promise((resolve) => setTimeout(resolve, 5));
        frame = hub.take();
      }
      expect(frame).toBeDefined();
      expect(frame?.capture.image.data.subarray(0, 4)).toEqual(
        new Uint8Array([17, 24, 39, 255]),
      );
      expect(frame?.decision.reason).toBe("initial");
      expect(frame?.decision.metrics.maskMs).toBeGreaterThanOrEqual(0);
      expect(encoded).toBeDefined();
      for (let i = 0; i + marker.length <= encoded!.length; i += 1) {
        expect([...encoded!.subarray(i, i + marker.length)]).not.toEqual(marker);
      }
      frame?.release();
    } finally {
      hub.stop();
      pipeline.dispose();
    }
  });
});
