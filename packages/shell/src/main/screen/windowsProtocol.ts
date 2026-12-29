export const WINDOWS_OPS = [
  "hello",
  "pick",
  "observe",
  "resolve",
  "act",
  "cancel",
  "release",
  "close",
] as const;

export type WindowsOp = (typeof WINDOWS_OPS)[number];

const MAX_CONTROL_BYTES = 65_536;
const MAX_IMAGE_BYTES = 8_388_608;
const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", { fatal: true });

export function isWindowsOp(value: unknown): value is WindowsOp {
  return typeof value === "string" && (WINDOWS_OPS as readonly string[]).includes(value);
}

export function validLength(value: number, image: boolean): boolean {
  return (
    Number.isSafeInteger(value) &&
    value > 0 &&
    value <= (image ? MAX_IMAGE_BYTES : MAX_CONTROL_BYTES)
  );
}

export function encodeFrame(value: unknown, image = false): Uint8Array {
  let text: string;
  try {
    text = JSON.stringify(value);
  } catch {
    throw new Error("WINDOWS_FRAME_INVALID");
  }
  const payload = encoder.encode(text);
  if (!validLength(payload.byteLength, image)) {
    throw new Error("WINDOWS_FRAME_TOO_LARGE");
  }
  const frame = new Uint8Array(4 + payload.byteLength);
  new DataView(frame.buffer).setUint32(0, payload.byteLength, true);
  frame.set(payload, 4);
  return frame;
}

export interface FrameDecoderOptions {
  readonly maxFrameBytes?: number;
}

/**
 * 严格长度帧解码器：先校验 4 字节小端长度再做缓冲，绝不在长度未验证前按对端声明扩容。
 */
export class FrameDecoder {
  private readonly maxFrameBytes: number;
  private buffer = new Uint8Array(0);

  constructor(options: FrameDecoderOptions = {}) {
    this.maxFrameBytes = Math.max(
      1,
      Math.min(MAX_IMAGE_BYTES, Math.floor(options.maxFrameBytes ?? MAX_IMAGE_BYTES)),
    );
  }

  feed(chunk: Uint8Array): unknown[] {
    if (!(chunk instanceof Uint8Array) || chunk.byteLength === 0) return [];
    const merged = new Uint8Array(this.buffer.byteLength + chunk.byteLength);
    merged.set(this.buffer, 0);
    merged.set(chunk, this.buffer.byteLength);
    this.buffer = merged;
    const output: unknown[] = [];
    while (this.buffer.byteLength >= 4) {
      const length = new DataView(
        this.buffer.buffer,
        this.buffer.byteOffset,
        4,
      ).getUint32(0, true);
      if (length === 0 || length > this.maxFrameBytes || length > MAX_IMAGE_BYTES) {
        this.buffer = new Uint8Array(0);
        throw new Error("WINDOWS_FRAME_TOO_LARGE");
      }
      if (this.buffer.byteLength < 4 + length) break;
      const payload = this.buffer.subarray(4, 4 + length);
      let parsed: unknown;
      try {
        parsed = JSON.parse(decoder.decode(payload));
      } catch {
        this.buffer = new Uint8Array(0);
        throw new Error("WINDOWS_FRAME_INVALID");
      }
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
        this.buffer = new Uint8Array(0);
        throw new Error("WINDOWS_FRAME_INVALID");
      }
      output.push(parsed);
      this.buffer = this.buffer.slice(4 + length);
    }
    return output;
  }

  reset(): void {
    this.buffer = new Uint8Array(0);
  }

  get bufferedBytes(): number {
    return this.buffer.byteLength;
  }
}

export const WINDOWS_FRAME_LIMITS = {
  control: MAX_CONTROL_BYTES,
  image: MAX_IMAGE_BYTES,
} as const;
