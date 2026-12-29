import type { Projection } from "loopsoar-core/screen";
import { Worker } from "node:worker_threads";
import {
  maskSurface,
  normalizeRgba,
  type MaskRect,
  type PixelOrder,
  type RgbaSurface,
} from "./mask.js";
import {
  ChangeGate,
  type FrameMetrics,
  type GateContext,
  type GateDecision,
} from "./changeGate.js";
import { FrameHub, type FrameHubOptions } from "./frameHub.js";

export interface CaptureSize {
  readonly width: number;
  readonly height: number;
}

export interface CaptureImageLike {
  getSize?(scaleFactor?: number): CaptureSize;
  toBitmap?(options?: { scaleFactor?: number }): Uint8Array;
  toPNG?(): Uint8Array;
}

export interface CaptureWebContentsLike {
  id?: number;
  isDestroyed?(): boolean;
  on?(event: string, callback: (...args: unknown[]) => void): void;
  getURL?(): string;
  getZoomFactor?(): number;
  executeJavaScript?(code: string, userGesture?: boolean): Promise<unknown>;
  capturePage(): Promise<CaptureImageLike>;
}

export interface CaptureViewLike {
  webContents: CaptureWebContentsLike;
  getBounds?(): { x: number; y: number; width: number; height: number };
}

export interface ScreenViewBinding {
  readonly sessionId: string;
  readonly tabId: string;
  readonly contentsId: number;
  readonly view: CaptureViewLike;
  readonly snapshot?: () => ScreenViewBindingState | null;
}

export interface ScreenViewBindingState {
  readonly attached: boolean;
  readonly visible: boolean;
  readonly navigating: boolean;
  readonly bounds: BrowserSurfaceState["bounds"] | null;
  readonly nav: number;
  readonly refs: number;
}

export function screenViewBindingState(entry: {
  readonly attached: boolean;
  readonly lastVisible?: boolean;
  readonly loading: boolean;
  readonly navigating?: boolean;
  readonly lastBounds?: BrowserSurfaceState["bounds"];
  readonly history: readonly string[];
  readonly index: number;
}): ScreenViewBindingState {
  return {
    attached: entry.attached,
    visible: entry.lastVisible === true,
    navigating: entry.loading || entry.navigating === true,
    bounds: entry.lastBounds ?? null,
    nav: entry.history.length * 1_000 + entry.index,
    refs: 0,
  };
}

export type ScreenViewRegistrar = (binding: ScreenViewBinding) => (() => void) | void;

/**
 * BrowserHost 的旁路绑定表：只接受创建视图时确定的 session/tab/contents 三元组，
 * 标签关闭或 WebContents 销毁时幂等解绑，避免旧画面端口被下一张标签误用。
 */
export class ScreenViewRegistry {
  private readonly entries = new Map<string, { dispose: () => void }>();

  constructor(private readonly register?: ScreenViewRegistrar) {}

  bind(
    sessionId: string,
    tabId: string,
    contentsId: number,
    view: CaptureViewLike,
    snapshot?: () => ScreenViewBindingState | null,
  ): boolean {
    if (!this.register || !sessionId || !tabId || !Number.isSafeInteger(contentsId) || contentsId < 0) {
      return false;
    }
    if (view.webContents.id !== contentsId) return false;
    const key = `${sessionId}::${tabId}`;
    this.releaseKey(key);
    const binding = Object.freeze<ScreenViewBinding>({
      sessionId,
      tabId,
      contentsId,
      view,
      ...(snapshot ? { snapshot } : {}),
    });
    let disposer: (() => void) | void;
    try {
      disposer = this.register(binding);
    } catch {
      return false;
    }
    let disposed = false;
    const entry = {
      dispose: (): void => {
        if (disposed) return;
        disposed = true;
        try {
          disposer?.();
        } catch {
          // 旁路清理失败不能阻断标签关闭或销毁。
        }
      },
    };
    this.entries.set(key, entry);
    view.webContents.on?.("destroyed", () => {
      if (this.entries.get(key) === entry) this.releaseKey(key);
    });
    return true;
  }

  release(sessionId: string, tabId: string): void {
    this.releaseKey(`${sessionId}::${tabId}`);
  }

  clear(): void {
    for (const key of [...this.entries.keys()]) this.releaseKey(key);
  }

  private releaseKey(key: string): void {
    const entry = this.entries.get(key);
    if (!entry) return;
    this.entries.delete(key);
    entry.dispose();
  }
}

export interface SensitiveMaskPlan {
  /** CSS 像素，坐标以网页视口左上角为原点。 */
  readonly rects: readonly MaskRect[];
  /** 调用后必须清掉 DOM/UIA 文本、value 等临时语义值。 */
  clear(): void;
}

export interface BrowserSurfaceState {
  readonly attached: boolean;
  readonly visible: boolean;
  readonly navigating: boolean;
  readonly bounds: { readonly x: number; readonly y: number; readonly width: number; readonly height: number };
  readonly nav: number;
  readonly refs: number;
  readonly maskVersion: number;
  readonly masks: SensitiveMaskPlan;
  /** 捕获页实际像素与 CSS 像素的比例。 */
  readonly dpr: number;
}

export interface BrowserSurfaceIdentity {
  readonly sessionId: string;
  readonly tabId: string;
  readonly contentsId: number;
  readonly nav: number;
  readonly refs: number;
}

export interface BrowserSurfaceMetrics {
  readonly captureMs: number;
  readonly maskMs: number;
}

export interface SurfaceCapture {
  readonly epoch: number;
  readonly identity: BrowserSurfaceIdentity;
  readonly capturedAt: number;
  readonly bounds: BrowserSurfaceState["bounds"];
  readonly projection: Projection;
  readonly image: RgbaSurface;
  readonly maskRects: readonly MaskRect[];
  readonly metrics: BrowserSurfaceMetrics;
  readonly released: boolean;
  release(): void;
}

export interface RawSurfaceCapture {
  readonly epoch: number;
  readonly identity: BrowserSurfaceIdentity;
  readonly capturedAt: number;
  readonly bounds: BrowserSurfaceState["bounds"];
  readonly projection: Projection;
  readonly width: number;
  readonly height: number;
  readonly pixelOrder: PixelOrder;
  readonly cssMasks: readonly MaskRect[];
  readonly maskExpandPx: number;
  readonly bitmap: Uint8Array;
  readonly captureMs: number;
  release(): void;
}

export interface RawSurfaceCapturePort {
  captureRaw(epoch: number): Promise<RawSurfaceCapture | null>;
}

export interface BrowserSurfaceOptions {
  readonly binding: ScreenViewBinding;
  /** 每次调用都返回当前身份；epoch 已失效或目标不可观察时返回 null。 */
  state(epoch: number): BrowserSurfaceState | null;
  /** NativeImage.toBitmap 的原生通道顺序；macOS 为 RGBA，Windows/Linux 为 BGRA。 */
  readonly pixelOrder?: PixelOrder;
  readonly maskExpandPx?: number;
  readonly now?: () => number;
  readonly maxDimension?: number;
  readonly maxPixels?: number;
}

const DEFAULT_MAX_DIMENSION = 16_384;
const DEFAULT_MAX_PIXELS = 50_000_000;

export function nativePixelOrder(platform: NodeJS.Platform = process.platform): PixelOrder {
  return platform === "darwin" ? "rgba" : "bgra";
}

function finiteRect(rect: MaskRect): boolean {
  return [rect.x, rect.y, rect.w, rect.h].every(Number.isFinite) && rect.w > 0 && rect.h > 0;
}

function validBounds(rect: BrowserSurfaceState["bounds"]): boolean {
  return (
    [rect.x, rect.y].every(Number.isFinite) &&
    Number.isFinite(rect.width) &&
    Number.isFinite(rect.height) &&
    rect.width > 0 &&
    rect.height > 0
  );
}

function sameBounds(
  left: BrowserSurfaceState["bounds"],
  right: BrowserSurfaceState["bounds"],
): boolean {
  return (
    left.x === right.x &&
    left.y === right.y &&
    left.width === right.width &&
    left.height === right.height
  );
}

function sameRects(left: readonly MaskRect[], right: readonly MaskRect[]): boolean {
  return (
    left.length === right.length &&
    left.every((rect, index) => {
      const other = right[index];
      return Boolean(
        other &&
        rect.x === other.x &&
        rect.y === other.y &&
        rect.w === other.w &&
        rect.h === other.h,
      );
    })
  );
}

function consumeMaskPlan(plan: SensitiveMaskPlan, bounds: BrowserSurfaceState["bounds"]): MaskRect[] {
  if (!plan || !Array.isArray(plan.rects) || typeof plan.clear !== "function") {
    throw new Error("MASK: 缺少可清除的敏感区域计划");
  }
  const rects: MaskRect[] = [];
  try {
    for (const raw of plan.rects) {
      if (!raw || !finiteRect(raw)) throw new Error("MASK: 敏感区域非法");
      const rect = { x: raw.x, y: raw.y, w: raw.w, h: raw.h };
      if (
        rect.x < 0 ||
        rect.y < 0 ||
        rect.x + rect.w > bounds.width + 1e-6 ||
        rect.y + rect.h > bounds.height + 1e-6
      ) {
        throw new Error("MASK: 敏感区域越界或错位");
      }
      rects.push(rect);
    }
  } finally {
    plan.clear();
  }
  return rects;
}

function toImageRects(
  rects: readonly MaskRect[],
  bounds: BrowserSurfaceState["bounds"],
  imageWidth: number,
  imageHeight: number,
): MaskRect[] {
  const scaleX = imageWidth / bounds.width;
  const scaleY = imageHeight / bounds.height;
  return rects.map((rect) => {
    const left = Math.max(0, Math.min(imageWidth, Math.floor(rect.x * scaleX)));
    const top = Math.max(0, Math.min(imageHeight, Math.floor(rect.y * scaleY)));
    const right = Math.max(0, Math.min(imageWidth, Math.ceil((rect.x + rect.w) * scaleX)));
    const bottom = Math.max(0, Math.min(imageHeight, Math.ceil((rect.y + rect.h) * scaleY)));
    if (right <= left || bottom <= top) throw new Error("MASK: 敏感区域投影为空");
    return { x: left, y: top, w: right - left, h: bottom - top };
  });
}

/**
 * 读取单个本地 WebContentsView 的安全捕获端口。
 * 前后两次身份检查夹住 capturePage；任何错代、隐藏、导航、尺寸或遮罩不一致都丢弃整帧。
 */
export class BrowserSurface implements RawSurfaceCapturePort {
  private readonly now: () => number;
  private readonly pixelOrder: PixelOrder;
  private readonly maskExpandPx: number;
  private readonly maxDimension: number;
  private readonly maxPixels: number;

  constructor(private readonly options: BrowserSurfaceOptions) {
    this.now = options.now ?? (() => performance.now());
    this.pixelOrder = options.pixelOrder ?? nativePixelOrder();
    this.maskExpandPx = options.maskExpandPx ?? 2;
    this.maxDimension = options.maxDimension ?? DEFAULT_MAX_DIMENSION;
    this.maxPixels = options.maxPixels ?? DEFAULT_MAX_PIXELS;
    if (!Number.isSafeInteger(this.maskExpandPx) || this.maskExpandPx < 0) {
      throw new Error("GEOMETRY: maskExpandPx 非法");
    }
  }

  async captureRaw(epoch: number): Promise<RawSurfaceCapture | null> {
    if (!Number.isSafeInteger(epoch) || epoch <= 0) return null;
    const binding = this.options.binding;
    if (!binding.sessionId || !binding.tabId || !binding.view) return null;
    const before = this.readState(epoch, true);
    if (!before) return null;
    if (!this.eligible(before, binding)) return null;

    const captureStarted = this.now();
    let image: CaptureImageLike;
    try {
      image = await binding.view.webContents.capturePage();
    } catch {
      throw new Error("CAPTURE_FAILED");
    }
    const captureMs = this.now() - captureStarted;

    const after = this.readState(epoch, false);
    if (
      !after ||
      !this.eligible(after, binding) ||
      before.nav !== after.nav ||
      before.refs !== after.refs ||
      before.maskVersion !== after.maskVersion ||
      before.dpr !== after.dpr ||
      !sameBounds(before.bounds, after.bounds) ||
      !sameRects(before.cssMasks, after.cssMasks)
    ) {
      return null;
    }

    if (
      !image ||
      typeof image.getSize !== "function" ||
      typeof image.toBitmap !== "function"
    ) {
      throw new Error("CAPTURE_EMPTY");
    }
    const size = image.getSize(after.dpr === 0 ? 1 : after.dpr);
    if (
      !size ||
      !Number.isSafeInteger(size.width) ||
      !Number.isSafeInteger(size.height) ||
      size.width <= 0 ||
      size.height <= 0 ||
      size.width > this.maxDimension ||
      size.height > this.maxDimension ||
      size.width * size.height > this.maxPixels
    ) {
      throw new Error("CAPTURE_SIZE");
    }
    let dpr = after.dpr;
    if (dpr === 0) {
      const scaleX = size.width / after.bounds.width;
      const scaleY = size.height / after.bounds.height;
      if (
        !Number.isFinite(scaleX) ||
        !Number.isFinite(scaleY) ||
        scaleX < 0.5 ||
        scaleX > 8 ||
        scaleY < 0.5 ||
        scaleY > 8 ||
        Math.abs(scaleX - scaleY) > 0.02
      ) {
        throw new Error("CAPTURE_SIZE");
      }
      dpr = (scaleX + scaleY) / 2;
    } else {
      const expectedWidth = Math.max(1, Math.round(after.bounds.width * dpr));
      const expectedHeight = Math.max(1, Math.round(after.bounds.height * dpr));
      if (size.width !== expectedWidth || size.height !== expectedHeight) {
        throw new Error("CAPTURE_SIZE");
      }
    }

    const source = after.dpr === 0
      ? image.toBitmap()
      : image.toBitmap({ scaleFactor: dpr });
    const expectedBytes = size.width * size.height * 4;
    if (!(source instanceof Uint8Array) || source.byteLength !== expectedBytes) {
      if (source instanceof Uint8Array) source.fill(0);
      throw new Error("MASK: 位图字节数与尺寸不符");
    }
    const owned = new Uint8Array(new ArrayBuffer(expectedBytes));
    owned.set(source);
    source.fill(0);
    let released = false;
    return {
      epoch,
      identity: {
        sessionId: binding.sessionId,
        tabId: binding.tabId,
        contentsId: binding.contentsId,
        nav: after.nav,
        refs: after.refs,
      },
      capturedAt: captureStarted,
      bounds: after.bounds,
      projection: {
        content: { x: 0, y: 0, w: size.width, h: size.height },
        source: { x: 0, y: 0, w: after.bounds.width, h: after.bounds.height },
        unit: "css",
      },
      width: size.width,
      height: size.height,
      pixelOrder: this.pixelOrder,
      cssMasks: after.cssMasks,
      maskExpandPx: this.maskExpandPx,
      bitmap: owned,
      captureMs: Math.max(0, captureMs),
      release(): void {
        if (released) return;
        released = true;
        owned.fill(0);
      },
    };
  }

  async capture(epoch: number): Promise<SurfaceCapture | null> {
    const captured = await this.captureRaw(epoch);
    if (!captured) return null;
    const maskStarted = this.now();
    let raw: RgbaSurface | undefined;
    try {
      raw = normalizeRgba({
        width: captured.width,
        height: captured.height,
        stride: captured.width * 4,
        order: captured.pixelOrder,
        data: captured.bitmap,
      });
      const imageMasks = toImageRects(
        captured.cssMasks,
        captured.bounds,
        captured.width,
        captured.height,
      );
      const maskRects = maskSurface(raw, imageMasks, { expand: captured.maskExpandPx });
      const maskMs = this.now() - maskStarted;
      let released = false;
      return {
        epoch: captured.epoch,
        identity: captured.identity,
        capturedAt: captured.capturedAt,
        bounds: captured.bounds,
        projection: captured.projection,
        image: raw,
        maskRects,
        metrics: { captureMs: captured.captureMs, maskMs: Math.max(0, maskMs) },
        get released() {
          return released;
        },
        release(): void {
          if (released) return;
          released = true;
          raw?.release();
        },
      };
    } catch (error) {
      raw?.release();
      captured.release();
      throw error;
    }
  }

  private readState(
    epoch: number,
    beforeCapture: boolean,
  ): (BrowserSurfaceState & { cssMasks: MaskRect[] }) | null {
    const state = this.options.state(epoch);
    if (!state) return null;
    const cssMasks = consumeMaskPlan(state.masks, state.bounds);
    if (!beforeCapture && (!state.visible || !state.attached || state.navigating)) return null;
    return { ...state, cssMasks };
  }

  private eligible(state: BrowserSurfaceState, binding: ScreenViewBinding): boolean {
    const wc = binding.view.webContents;
    if (
      !state.attached ||
      !state.visible ||
      state.navigating ||
      !validBounds(state.bounds) ||
      !Number.isFinite(state.dpr) ||
      state.dpr < 0 ||
      state.dpr > 8 ||
      wc.id !== binding.contentsId ||
      wc.isDestroyed?.() === true
    ) {
      return false;
    }
    const actual = binding.view.getBounds?.();
    return !actual || sameBounds(actual, state.bounds);
  }
}

export interface GatedSurfaceFrame {
  readonly capture: SurfaceCapture;
  readonly decision: GateDecision;
  readonly released: boolean;
  release(): void;
}

export interface GatedFrameSource {
  capture(epoch: number, waitMs: number): Promise<GatedSurfaceFrame | null>;
  nextDelay(): number;
}

/**
 * 将安全捕获端口接到变化门控。重复帧在进入最新槽前释放；强制/语义触发只消费一次。
 */
export class ScreenFramePipeline implements GatedFrameSource {
  private queued: GateContext = {};

  constructor(
    private readonly surface: BrowserSurface,
    private readonly gate: ChangeGate,
    private readonly baseContext: GateContext = {},
  ) {}

  trigger(context: GateContext): void {
    this.queued = {
      ...this.queued,
      ...(context.force === true ? { force: true } : {}),
      ...(context.semanticChange === true ? { semanticChange: true } : {}),
      ...(context.criticalChange === true ? { criticalChange: true } : {}),
      ...(context.interacting === true ? { interacting: true } : {}),
      ...(context.ignoreRects ? { ignoreRects: context.ignoreRects } : {}),
    };
  }

  async capture(epoch: number, waitMs: number): Promise<GatedSurfaceFrame | null> {
    const capture = await this.surface.capture(epoch);
    if (!capture) return null;
    const context = this.takeContext();
    try {
      const decision = this.gate.evaluate(capture.image, {
        ...this.baseContext,
        ...context,
        waitMs,
        captureMs: capture.metrics.captureMs,
        maskMs: capture.metrics.maskMs,
      });
      if (!decision.emit) {
        capture.release();
        return null;
      }
      let released = false;
      return {
        capture,
        decision,
        get released() {
          return released;
        },
        release(): void {
          if (released) return;
          released = true;
          decision.jpeg?.fill(0);
          capture.release();
        },
      };
    } catch (error) {
      capture.release();
      throw error;
    }
  }

  nextDelay(): number {
    return this.gate.nextDelay();
  }

  reset(): void {
    this.queued = {};
    this.gate.reset();
  }

  private takeContext(): GateContext {
    const context = this.queued;
    this.queued = {};
    return context;
  }
}

interface WorkerResponse {
  readonly emit: boolean;
  readonly encode: boolean;
  readonly reason: string;
  readonly bitmap?: Uint8Array | ArrayBuffer;
  readonly nativeBitmap?: Uint8Array | ArrayBuffer;
  readonly thumbnail?: Uint8Array;
  readonly maskRects: readonly MaskRect[];
  readonly metrics: {
    readonly waitMs: number;
    readonly captureMs: number;
    readonly maskMs: number;
    readonly resizeMs: number;
    readonly gateMs: number;
    readonly encodeMs: number;
  };
  readonly nextDelayMs: number;
}

export interface WorkerScreenFramePipelineOptions {
  encodeJpeg?: (surface: RgbaSurface) => Uint8Array;
  encodeJpegNative?: (bytes: Uint8Array, width: number, height: number) => Uint8Array;
  baseContext?: GateContext;
  workerUrl?: URL;
}

const GATE_REASONS = new Set<GateDecision["reason"]>([
  "initial",
  "changed",
  "semantic",
  "critical",
  "forced",
  "heartbeat",
  "unchanged",
  "black",
]);

function workerErrorCode(value: unknown): string {
  const code = (value as { code?: unknown } | null)?.code;
  return typeof code === "string" && /^[A-Z_]{3,40}$/.test(code) ? code : "WORKER_FAILED";
}

function adoptMaskedSurface(bytes: Uint8Array, width: number, height: number): RgbaSurface {
  if (
    !(bytes instanceof Uint8Array) ||
    !Number.isSafeInteger(width) ||
    !Number.isSafeInteger(height) ||
    width <= 0 ||
    height <= 0 ||
    bytes.byteLength !== width * height * 4
  ) {
    if (bytes instanceof Uint8Array) bytes.fill(0);
    throw new Error("WORKER_RESULT");
  }
  let released = false;
  return {
    width,
    height,
    data: bytes,
    get released() {
      return released;
    },
    release(): void {
      if (released) return;
      released = true;
      bytes.fill(0);
    },
  };
}

function workerMaskRects(value: unknown, width: number, height: number): MaskRect[] {
  if (!Array.isArray(value)) throw new Error("WORKER_RESULT");
  return value.map((raw) => {
    const rect = raw as Partial<MaskRect> | null;
    if (
      !rect ||
      !Number.isSafeInteger(rect.x) ||
      !Number.isSafeInteger(rect.y) ||
      !Number.isSafeInteger(rect.w) ||
      !Number.isSafeInteger(rect.h) ||
      rect.x! < 0 ||
      rect.y! < 0 ||
      rect.w! <= 0 ||
      rect.h! <= 0 ||
      rect.x! + rect.w! > width ||
      rect.y! + rect.h! > height
    ) {
      throw new Error("WORKER_RESULT");
    }
    return { x: rect.x!, y: rect.y!, w: rect.w!, h: rect.h! };
  });
}

/**
 * 有界单 worker 像素流水线。主线程只转移原始缓冲并接收已遮罩帧；
 * 通道转换、遮罩、灰度缩略、变化比较都在 worker 内完成。
 */
export class WorkerScreenFramePipeline implements GatedFrameSource {
  private readonly workerUrl: URL;
  private worker: Worker | undefined;
  private pending:
    | {
        readonly id: number;
        resolve(response: WorkerResponse): void;
        reject(error: Error): void;
      }
    | undefined;
  private nextId = 0;
  private busy = false;
  private disposed = false;
  private queued: GateContext = {};
  private delayMs = 500;

  constructor(
    private readonly surface: RawSurfaceCapturePort,
    private readonly options: WorkerScreenFramePipelineOptions = {},
  ) {
    this.workerUrl = options.workerUrl ?? new URL("./frameWorker.mjs", import.meta.url);
  }

  trigger(context: GateContext): void {
    this.queued = {
      ...this.queued,
      ...(context.force === true ? { force: true } : {}),
      ...(context.semanticChange === true ? { semanticChange: true } : {}),
      ...(context.criticalChange === true ? { criticalChange: true } : {}),
      ...(context.interacting === true ? { interacting: true } : {}),
      ...(context.ignoreRects ? { ignoreRects: context.ignoreRects } : {}),
    };
  }

  async capture(epoch: number, waitMs: number): Promise<GatedSurfaceFrame | null> {
    if (this.disposed) throw new Error("WORKER_DISPOSED");
    if (this.busy) throw new Error("WORKER_BUSY");
    this.busy = true;
    let raw: RawSurfaceCapture | null = null;
    try {
      raw = await this.surface.captureRaw(epoch);
      if (!raw) return null;
      const context = { ...this.options.baseContext, ...this.takeContext() };
      const worker = this.ensureWorker();
      const id = ++this.nextId;
      const buffer = raw.bitmap.buffer as ArrayBuffer;
      const response = new Promise<WorkerResponse>((resolve, reject) => {
        this.pending = { id, resolve, reject };
      });
      try {
        worker.postMessage({
          type: "process",
          id,
          bitmap: raw.bitmap,
          width: raw.width,
          height: raw.height,
          pixelOrder: raw.pixelOrder,
          bounds: raw.bounds,
          cssMasks: raw.cssMasks,
          maskExpandPx: raw.maskExpandPx,
          waitMs,
          captureMs: raw.captureMs,
          context,
          nativeEncode: Boolean(this.options.encodeJpegNative),
        }, [buffer]);
      } catch {
        raw.release();
        this.rejectPending("WORKER_FAILED");
        throw new Error("WORKER_FAILED");
      }
      const result = await response;
      if (!result.emit) return null;
      const width = raw.width;
      const height = raw.height;
      const bytes = result.bitmap instanceof Uint8Array
        ? result.bitmap
        : result.bitmap instanceof ArrayBuffer
          ? new Uint8Array(result.bitmap)
          : undefined;
      if (!bytes) throw new Error("WORKER_RESULT");
      const surface = adoptMaskedSurface(bytes, width, height);
      const nativeBytes = result.nativeBitmap instanceof Uint8Array
        ? result.nativeBitmap
        : result.nativeBitmap instanceof ArrayBuffer
          ? new Uint8Array(result.nativeBitmap)
          : undefined;
      try {
        if (!GATE_REASONS.has(result.reason as GateDecision["reason"])) {
          throw new Error("WORKER_RESULT");
        }
        const decisionBase: Omit<FrameMetrics, "encodeMs" | "totalMs"> = {
          waitMs: Math.max(0, Number(result.metrics.waitMs) || 0),
          captureMs: Math.max(0, Number(result.metrics.captureMs) || 0),
          maskMs: Math.max(0, Number(result.metrics.maskMs) || 0),
          resizeMs: Math.max(0, Number(result.metrics.resizeMs) || 0),
          gateMs: Math.max(0, Number(result.metrics.gateMs) || 0),
        };
        const workerEncodeMs = Math.max(0, Number(result.metrics.encodeMs) || 0);
        let jpeg: Uint8Array | undefined;
        const encodeStarted = performance.now();
        if (result.encode && this.options.encodeJpegNative && nativeBytes) {
          jpeg = this.options.encodeJpegNative(nativeBytes, width, height);
        } else if (result.encode && this.options.encodeJpeg) {
          jpeg = this.options.encodeJpeg(surface);
        }
        const encodeMs = workerEncodeMs + Math.max(0, performance.now() - encodeStarted);
        if (nativeBytes && nativeBytes.buffer !== surface.data.buffer) nativeBytes.fill(0);
        const totalMs =
          decisionBase.waitMs +
          decisionBase.captureMs +
          decisionBase.maskMs +
          decisionBase.resizeMs +
          decisionBase.gateMs +
          encodeMs;
        const metrics: FrameMetrics = { ...decisionBase, encodeMs, totalMs };
        const thumbnail = result.thumbnail instanceof Uint8Array
          ? Uint8Array.from(result.thumbnail)
          : undefined;
        const maskRects = workerMaskRects(result.maskRects, width, height);
        this.delayMs = Math.max(16, Math.min(60_000, Number(result.nextDelayMs) || 500));
        const decision: GateDecision = {
          emit: true,
          encode: result.encode,
          reason: result.reason as GateDecision["reason"],
          ...(thumbnail ? { thumbnail } : {}),
          ...(jpeg ? { jpeg } : {}),
          metrics,
          nextDelayMs: this.delayMs,
        };
        let released = false;
        const capture: SurfaceCapture = {
          epoch: raw.epoch,
          identity: raw.identity,
          capturedAt: raw.capturedAt,
          bounds: raw.bounds,
          projection: raw.projection,
          image: surface,
          maskRects,
          metrics: { captureMs: raw.captureMs, maskMs: decisionBase.maskMs },
          get released() {
            return released;
          },
          release(): void {
            if (released) return;
            released = true;
            jpeg?.fill(0);
            surface.release();
          },
        };
        return {
          capture,
          decision,
          get released() {
            return capture.released;
          },
          release(): void {
            capture.release();
          },
        };
      } catch (error) {
        if (nativeBytes && nativeBytes.buffer !== surface.data.buffer) nativeBytes.fill(0);
        surface.release();
        throw error;
      }
    } finally {
      this.busy = false;
    }
  }

  nextDelay(): number {
    return this.delayMs;
  }

  reset(): void {
    this.queued = {};
    this.delayMs = 500;
    this.stopWorker("WORKER_RESET");
  }

  dispose(): void {
    this.disposed = true;
    this.queued = {};
    this.stopWorker("WORKER_DISPOSED");
  }

  private takeContext(): GateContext {
    const context = this.queued;
    this.queued = {};
    return context;
  }

  private ensureWorker(): Worker {
    if (this.worker) return this.worker;
    const worker = new Worker(this.workerUrl);
    worker.on("message", (message: unknown) => {
      if (this.worker !== worker) return;
      const value = message as { type?: unknown; id?: unknown; response?: unknown; code?: unknown };
      if (value.type === "result" && typeof value.id === "number" && this.pending?.id === value.id) {
        const pending = this.pending;
        this.pending = undefined;
        pending.resolve(value.response as WorkerResponse);
        return;
      }
      if (value.type === "error" && typeof value.id === "number" && this.pending?.id === value.id) {
        const pending = this.pending;
        this.pending = undefined;
        pending.reject(new Error(workerErrorCode({ code: value.code })));
      }
    });
    worker.on("error", () => this.failWorker(worker));
    worker.on("exit", () => this.failWorker(worker));
    this.worker = worker;
    return worker;
  }

  private failWorker(worker: Worker): void {
    if (this.worker !== worker) return;
    this.worker = undefined;
    this.rejectPending("WORKER_FAILED");
    void worker.terminate().catch(() => undefined);
  }

  private stopWorker(code: string): void {
    const worker = this.worker;
    this.worker = undefined;
    this.rejectPending(code);
    if (worker) void worker.terminate().catch(() => undefined);
  }

  private rejectPending(code: string): void {
    const pending = this.pending;
    this.pending = undefined;
    pending?.reject(new Error(code));
  }
}

export function createScreenFrameHub(
  pipeline: GatedFrameSource,
  options: Pick<FrameHubOptions<GatedSurfaceFrame>, "onCaptureError" | "onAvailable"> = {},
): FrameHub<GatedSurfaceFrame> {
  return new FrameHub<GatedSurfaceFrame>({
    capture: (epoch, waitMs) => pipeline.capture(epoch, waitMs),
    release: (frame) => frame.release(),
    cadence: () => pipeline.nextDelay(),
    onCaptureError: options.onCaptureError,
    onAvailable: options.onAvailable,
  });
}
