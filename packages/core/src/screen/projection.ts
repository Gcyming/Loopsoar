import type { Point, Projection, Size } from "./types.js";

function finite(value: number): boolean {
  return Number.isFinite(value);
}

function geometryError(): Error {
  return new Error("GEOMETRY: 屏幕几何参数非法");
}

/**
 * 把图内整数像素索引投影到源坐标，使用像素中心而不是像素左上角。
 * 半开区间 [start, start + size) 之外的输入直接拒绝，不做钳制。
 */
export function project(i: number, start: number, size: number, offset: number, span: number): number {
  if (!finite(start) || !finite(offset) || !finite(size) || !finite(span) || size <= 0 || span <= 0) {
    throw geometryError();
  }
  if (!Number.isSafeInteger(i)) throw geometryError();
  if (i < start || i >= start + size) throw new Error("OUTSIDE: 图像坐标越界");
  return offset + (i - start + 0.5) * span / size;
}

/** CSS 坐标按当前页面 zoom 转成 Electron 输入坐标；最后只在这里取整一次。 */
export function inputAxis(css: number, zoom: number): number {
  if (!finite(css) || !finite(zoom) || zoom <= 0) throw geometryError();
  return Math.round(css * zoom);
}

export function inputPoint(point: Point, zoom: number): Point {
  return { x: inputAxis(point.x, zoom), y: inputAxis(point.y, zoom) };
}

function validateRect(rect: Projection["content"] | Projection["source"], integral: boolean, name: string): void {
  if (!rect || ![rect.x, rect.y, rect.w, rect.h].every(finite) || rect.w <= 0 || rect.h <= 0) {
    throw new Error(`GEOMETRY: ${name} 非法`);
  }
  if (integral && (!Number.isSafeInteger(rect.x) || !Number.isSafeInteger(rect.y) ||
      !Number.isSafeInteger(rect.w) || !Number.isSafeInteger(rect.h))) {
    throw new Error(`GEOMETRY: ${name} 必须为整数`);
  }
}

export function validateProjection(projection: Projection, image?: Size): Projection {
  if (!projection || (projection.unit !== "css" && projection.unit !== "physical")) throw geometryError();
  if (projection.rotation !== undefined && projection.rotation !== 0) {
    throw new Error("ROTATED: 旋转画面尚未标定");
  }
  validateRect(projection.content, true, "content");
  validateRect(projection.source, false, "source");
  if (projection.content.x < 0 || projection.content.y < 0) throw geometryError();
  if (image) {
    if (!finite(image.w) || !finite(image.h) || !Number.isSafeInteger(image.w) || !Number.isSafeInteger(image.h) ||
        image.w <= 0 || image.h <= 0) {
      throw new Error("GEOMETRY: image 尺寸非法");
    }
    if (projection.content.x + projection.content.w > image.w ||
        projection.content.y + projection.content.h > image.h) {
      throw new Error("GEOMETRY: content 超出图像范围");
    }
  }
  return projection;
}

/** 图像像素点 → source 坐标（浏览器为 CSS 视口，桌面为物理坐标）。 */
export function projectPoint(point: Point, projection: Projection, image?: Size): Point {
  validateProjection(projection, image);
  return {
    x: project(point.x, projection.content.x, projection.content.w, projection.source.x, projection.source.w),
    y: project(point.y, projection.content.y, projection.content.h, projection.source.y, projection.source.h),
  };
}
