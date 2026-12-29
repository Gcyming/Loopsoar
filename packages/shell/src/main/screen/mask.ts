/**
 * 原始位图归一化与实色遮罩。
 *
 * 这里只处理本地像素，不缩放、不编码、不落盘。秘密区域必须在生成缩略图或 JPEG 前
 * 变成不透明实色，并把 Electron 返回的临时位图缓冲清零。
 */

export type PixelOrder = "rgba" | "bgra";

export interface RawBitmap {
  width: number;
  height: number;
  stride?: number;
  order: PixelOrder;
  data: Uint8Array;
}

export interface RgbaSurface {
  readonly width: number;
  readonly height: number;
  readonly data: Uint8Array;
  readonly released: boolean;
  release(): void;
}

export interface MaskRect {
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
}

export interface MaskOptions {
  /** 向敏感矩形四周额外扩展的像素数，防止抗锯齿和子像素泄露。 */
  expand?: number;
  /** 不透明 RGBA 实色。 */
  fill?: readonly [number, number, number, number];
}

const DEFAULT_FILL = [17, 24, 39, 255] as const;

function positiveDimension(value: number, name: string): void {
  if (!Number.isSafeInteger(value) || value <= 0) {
    throw new Error(`MASK: ${name} 非法`);
  }
}

function validateFill(fill: readonly number[]): asserts fill is readonly [number, number, number, number] {
  if (
    fill.length !== 4 ||
    fill.some((channel) => !Number.isInteger(channel) || channel < 0 || channel > 255) ||
    fill[3] !== 255
  ) {
    throw new Error("MASK: 遮罩必须是不透明 RGBA 实色");
  }
}

export function normalizeRgba(raw: RawBitmap): RgbaSurface {
  try {
    positiveDimension(raw.width, "width");
    positiveDimension(raw.height, "height");
    const packed = raw.width * 4;
    const stride = raw.stride ?? packed;
    if (!Number.isSafeInteger(stride) || stride < packed || raw.data.length !== stride * raw.height) {
      throw new Error("MASK: 位图 stride 与真实尺寸不符");
    }
    if (raw.order !== "rgba" && raw.order !== "bgra") {
      throw new Error("MASK: 未知像素通道顺序");
    }
    const data = new Uint8Array(raw.width * raw.height * 4);
    for (let y = 0; y < raw.height; y += 1) {
      const sourceRow = y * stride;
      const targetRow = y * packed;
      for (let x = 0; x < raw.width; x += 1) {
        const source = sourceRow + x * 4;
        const target = targetRow + x * 4;
        if (raw.order === "bgra") {
          data[target] = raw.data[source + 2]!;
          data[target + 1] = raw.data[source + 1]!;
          data[target + 2] = raw.data[source]!;
          data[target + 3] = raw.data[source + 3]!;
        } else {
          data[target] = raw.data[source]!;
          data[target + 1] = raw.data[source + 1]!;
          data[target + 2] = raw.data[source + 2]!;
          data[target + 3] = raw.data[source + 3]!;
        }
      }
    }
    let released = false;
    return {
      width: raw.width,
      height: raw.height,
      data,
      get released() {
        return released;
      },
      release(): void {
        if (released) return;
        released = true;
        data.fill(0);
      },
    };
  } finally {
    raw.data?.fill(0);
  }
}

function normalizedRects(
  rects: readonly MaskRect[],
  width: number,
  height: number,
  expand: number,
): MaskRect[] {
  if (!Number.isSafeInteger(expand) || expand < 0) throw new Error("MASK: expand 非法");
  const expanded: MaskRect[] = [];
  for (const rect of rects) {
    const values = [rect.x, rect.y, rect.w, rect.h];
    if (
      values.some((value) => !Number.isSafeInteger(value)) ||
      rect.x < 0 ||
      rect.y < 0 ||
      rect.w <= 0 ||
      rect.h <= 0 ||
      rect.x + rect.w > width ||
      rect.y + rect.h > height
    ) {
      throw new Error("MASK: 遮罩矩形越界或错位");
    }
    const x = Math.max(0, rect.x - expand);
    const y = Math.max(0, rect.y - expand);
    const right = Math.min(width, rect.x + rect.w + expand);
    const bottom = Math.min(height, rect.y + rect.h + expand);
    expanded.push({ x, y, w: right - x, h: bottom - y });
  }
  expanded.sort((a, b) => a.y - b.y || a.x - b.x);
  const merged: MaskRect[] = [];
  for (const rect of expanded) {
    const last = merged[merged.length - 1];
    if (
      !last ||
      rect.y >= last.y + last.h ||
      rect.x >= last.x + last.w ||
      rect.x + rect.w <= last.x
    ) {
      merged.push(rect);
      continue;
    }
    const x = Math.min(last.x, rect.x);
    const y = Math.min(last.y, rect.y);
    const right = Math.max(last.x + last.w, rect.x + rect.w);
    const bottom = Math.max(last.y + last.h, rect.y + rect.h);
    merged[merged.length - 1] = { x, y, w: right - x, h: bottom - y };
  }
  return merged;
}

export function maskSurface(
  surface: RgbaSurface,
  rects: readonly MaskRect[],
  options: MaskOptions = {},
): MaskRect[] {
  if (surface.released) throw new Error("MASK: 位图已释放");
  const fill = options.fill ?? DEFAULT_FILL;
  validateFill(fill);
  const normalized = normalizedRects(
    rects,
    surface.width,
    surface.height,
    options.expand ?? 2,
  );
  for (let index = normalized.length - 1; index >= 0; index -= 1) {
    const rect = normalized[index]!;
    for (let y = rect.y; y < rect.y + rect.h; y += 1) {
      const row = y * surface.width * 4;
      for (let x = rect.x; x < rect.x + rect.w; x += 1) {
        const offset = row + x * 4;
        surface.data[offset] = fill[0];
        surface.data[offset + 1] = fill[1];
        surface.data[offset + 2] = fill[2];
        surface.data[offset + 3] = fill[3];
      }
    }
  }
  return normalized;
}

/** 把已遮罩的 RGBA 表面复制成 Electron NativeImage.createFromBitmap 所需的本机通道序。 */
export function nativeBitmapBytes(surface: RgbaSurface, order: PixelOrder): Uint8Array {
  if (surface.released) throw new Error("MASK: 位图已释放");
  if (surface.data.length !== surface.width * surface.height * 4) {
    throw new Error("MASK: 位图尺寸不符");
  }
  if (order === "rgba") return surface.data.slice();
  if (order !== "bgra") throw new Error("MASK: 未知像素通道顺序");
  const output = new Uint8Array(surface.data.length);
  for (let offset = 0; offset < surface.data.length; offset += 4) {
    output[offset] = surface.data[offset + 2]!;
    output[offset + 1] = surface.data[offset + 1]!;
    output[offset + 2] = surface.data[offset]!;
    output[offset + 3] = surface.data[offset + 3]!;
  }
  return output;
}
