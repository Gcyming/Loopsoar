import type { MaskRect, RgbaSurface } from "./mask.js";

const THUMB_WIDTH = 96;
const THUMB_HEIGHT = 60;
const MEAN_THRESHOLD = 1.5;
const BLOCK_SIZE = 4;
const BLOCK_THRESHOLD = 6;
const HEARTBEAT_MS = 2_000;
const ACTIVE_WINDOW_MS = 2_000;
const INTERACTION_WINDOW_MS = 300;
const INTERACTIVE_DELAY_MS = 50;
const ACTIVE_DELAY_MS = 100;
const IDLE_DELAY_MS = 500;

export interface FrameMetrics {
  readonly waitMs: number;
  readonly captureMs: number;
  readonly maskMs: number;
  readonly resizeMs: number;
  readonly gateMs: number;
  readonly encodeMs: number;
  readonly totalMs: number;
}

export interface GateContext {
  force?: boolean;
  semanticChange?: boolean;
  criticalChange?: boolean;
  interacting?: boolean;
  ignoreRects?: readonly MaskRect[];
  waitMs?: number;
  captureMs?: number;
  maskMs?: number;
}

export interface GateDecision {
  readonly emit: boolean;
  readonly encode: boolean;
  readonly reason: "initial" | "changed" | "semantic" | "critical" | "forced" | "heartbeat" | "unchanged" | "black";
  readonly thumbnail?: Uint8Array;
  readonly jpeg?: Uint8Array;
  readonly metrics: FrameMetrics;
  readonly nextDelayMs: number;
}

export interface ChangeGateOptions {
  now?: () => number;
  encodeJpeg?: (surface: RgbaSurface) => Uint8Array;
}

interface GrayFrame {
  width: number;
  height: number;
  full: Uint8Array;
  thumb: Uint8Array;
  thumbWidth: number;
  thumbHeight: number;
}

function frameGeometry(surface: RgbaSurface): void {
  if (surface.released) throw new Error("FRAME_RELEASED");
  if (
    !Number.isSafeInteger(surface.width) ||
    !Number.isSafeInteger(surface.height) ||
    surface.width <= 0 ||
    surface.height <= 0 ||
    surface.data.length !== surface.width * surface.height * 4
  ) {
    throw new Error("FRAME_GEOMETRY");
  }
}

function thumbnailSize(width: number, height: number): { width: number; height: number } {
  const scale = Math.min(THUMB_WIDTH / width, THUMB_HEIGHT / height, 1);
  return {
    width: Math.max(1, Math.round(width * scale)),
    height: Math.max(1, Math.round(height * scale)),
  };
}

function grayFrame(surface: RgbaSurface): { frame: GrayFrame; black: boolean } {
  const size = surface.width * surface.height;
  const full = new Uint8Array(size);
  let sum = 0;
  let max = 0;
  for (let pixel = 0; pixel < size; pixel += 1) {
    const offset = pixel * 4;
    const alpha = surface.data[offset + 3]!;
    const luminance = Math.round(
      (surface.data[offset]! * 0.299 + surface.data[offset + 1]! * 0.587 + surface.data[offset + 2]! * 0.114) *
      alpha / 255,
    );
    full[pixel] = luminance;
    sum += luminance;
    if (luminance > max) max = luminance;
  }
  const black = sum / size < 2 && max < 8;
  const thumbSize = thumbnailSize(surface.width, surface.height);
  const thumb = new Uint8Array(thumbSize.width * thumbSize.height);
  for (let ty = 0; ty < thumbSize.height; ty += 1) {
    const y0 = Math.floor(ty * surface.height / thumbSize.height);
    const y1 = Math.max(y0 + 1, Math.ceil((ty + 1) * surface.height / thumbSize.height));
    for (let tx = 0; tx < thumbSize.width; tx += 1) {
      const x0 = Math.floor(tx * surface.width / thumbSize.width);
      const x1 = Math.max(x0 + 1, Math.ceil((tx + 1) * surface.width / thumbSize.width));
      let total = 0;
      let count = 0;
      for (let y = y0; y < y1; y += 1) {
        const row = y * surface.width;
        for (let x = x0; x < x1; x += 1) {
          total += full[row + x]!;
          count += 1;
        }
      }
      thumb[ty * thumbSize.width + tx] = Math.round(total / Math.max(1, count));
    }
  }
  return {
    frame: {
      width: surface.width,
      height: surface.height,
      full,
      thumb,
      thumbWidth: thumbSize.width,
      thumbHeight: thumbSize.height,
    },
    black,
  };
}

function blockIsIgnored(
  x: number,
  y: number,
  w: number,
  h: number,
  rects: readonly MaskRect[] | undefined,
): boolean {
  if (!rects?.length) return false;
  return rects.some((rect) => x >= rect.x && y >= rect.y && x + w <= rect.x + rect.w && y + h <= rect.y + rect.h);
}

function visualChange(current: GrayFrame, previous: GrayFrame, ignoreRects?: readonly MaskRect[]): boolean {
  if (current.width !== previous.width || current.height !== previous.height) return true;
  let thumbnailDelta = 0;
  for (let i = 0; i < current.thumb.length; i += 1) {
    thumbnailDelta += Math.abs(current.thumb[i]! - previous.thumb[i]!);
  }
  if (thumbnailDelta / current.thumb.length >= MEAN_THRESHOLD) return true;

  for (let y = 0; y < current.height; y += BLOCK_SIZE) {
    const blockHeight = Math.min(BLOCK_SIZE, current.height - y);
    for (let x = 0; x < current.width; x += BLOCK_SIZE) {
      const blockWidth = Math.min(BLOCK_SIZE, current.width - x);
      if (blockIsIgnored(x, y, blockWidth, blockHeight, ignoreRects)) continue;
      let currentSum = 0;
      let previousSum = 0;
      for (let row = y; row < y + blockHeight; row += 1) {
        const offset = row * current.width + x;
        for (let column = 0; column < blockWidth; column += 1) {
          currentSum += current.full[offset + column]!;
          previousSum += previous.full[offset + column]!;
        }
      }
      const count = blockWidth * blockHeight;
      if (Math.abs(currentSum - previousSum) / count > BLOCK_THRESHOLD) return true;
    }
  }
  return false;
}

function clearGray(frame: GrayFrame | undefined): void {
  if (!frame) return;
  frame.full.fill(0);
  frame.thumb.fill(0);
}

/**
 * 变化门控：先生成灰度缩略图，再用均值与 4x4 块局部差判断是否值得编码。
 * 只保留灰度摘要，不保留可还原画面的原始像素。
 */
export class ChangeGate {
  private readonly now: () => number;
  private previous: GrayFrame | undefined;
  private lastEmittedAt: number | undefined;
  private lastChangeAt: number | undefined;
  private interactionUntil = -Infinity;

  constructor(private readonly options: ChangeGateOptions = {}) {
    this.now = options.now ?? (() => performance.now());
  }

  evaluate(surface: RgbaSurface, context: GateContext = {}): GateDecision {
    frameGeometry(surface);
    const started = this.now();
    if (context.interacting) this.interactionUntil = Math.max(this.interactionUntil, started + INTERACTION_WINDOW_MS);
    const resized = grayFrame(surface);
    const resizeMs = this.now() - started;
    if (resized.black) {
      resized.frame.full.fill(0);
      resized.frame.thumb.fill(0);
      return this.decision(false, false, "black", undefined, undefined, {
        ...this.priorMetrics(context),
        resizeMs,
        gateMs: 0,
        encodeMs: 0,
      });
    }

    const gateStarted = this.now();
    let reason: GateDecision["reason"] | null = null;
    if (!this.previous) reason = "initial";
    else if (context.force) reason = "forced";
    else if (context.criticalChange) reason = "critical";
    else if (context.semanticChange) reason = "semantic";
    else if (visualChange(resized.frame, this.previous, context.ignoreRects)) reason = "changed";
    else if (this.lastEmittedAt === undefined || started - this.lastEmittedAt >= HEARTBEAT_MS) reason = "heartbeat";

    if (!reason) {
      resized.frame.full.fill(0);
      resized.frame.thumb.fill(0);
      const gateMs = this.now() - gateStarted;
      return this.decision(false, false, "unchanged", undefined, undefined, {
        ...this.priorMetrics(context),
        resizeMs,
        gateMs,
        encodeMs: 0,
      });
    }

    const encode = reason !== "heartbeat";
    let jpeg: Uint8Array | undefined;
    const encodeStarted = this.now();
    if (encode && this.options.encodeJpeg) jpeg = this.options.encodeJpeg(surface);
    const encodeMs = this.now() - encodeStarted;
    const gateMs = encodeStarted - gateStarted;

    clearGray(this.previous);
    this.previous = resized.frame;
    this.lastEmittedAt = started;
    if (reason !== "heartbeat") this.lastChangeAt = started;
    const metrics: Omit<FrameMetrics, "totalMs"> = {
      ...this.priorMetrics(context),
      resizeMs,
      gateMs,
      encodeMs,
    };
    return this.decision(
      true,
      encode,
      reason,
      resized.frame.thumb.slice(),
      jpeg,
      metrics,
    );
  }

  nextDelay(now = this.now()): number {
    if (now < this.interactionUntil) return INTERACTIVE_DELAY_MS;
    if (this.lastChangeAt !== undefined && now - this.lastChangeAt < ACTIVE_WINDOW_MS) return ACTIVE_DELAY_MS;
    return IDLE_DELAY_MS;
  }

  reset(): void {
    clearGray(this.previous);
    this.previous = undefined;
    this.lastEmittedAt = undefined;
    this.lastChangeAt = undefined;
    this.interactionUntil = -Infinity;
  }

  private priorMetrics(context: GateContext): Pick<FrameMetrics, "waitMs" | "captureMs" | "maskMs"> {
    return {
      waitMs: Math.max(0, Number(context.waitMs) || 0),
      captureMs: Math.max(0, Number(context.captureMs) || 0),
      maskMs: Math.max(0, Number(context.maskMs) || 0),
    };
  }

  private decision(
    emit: boolean,
    encode: boolean,
    reason: GateDecision["reason"],
    thumbnail: Uint8Array | undefined,
    jpeg: Uint8Array | undefined,
    metrics: Omit<FrameMetrics, "totalMs">,
  ): GateDecision {
    const totalMs = metrics.waitMs + metrics.captureMs + metrics.maskMs + metrics.resizeMs + metrics.gateMs + metrics.encodeMs;
    return {
      emit,
      encode,
      reason,
      ...(thumbnail ? { thumbnail } : {}),
      ...(jpeg ? { jpeg } : {}),
      metrics: { ...metrics, totalMs },
      nextDelayMs: this.nextDelay(),
    };
  }
}
