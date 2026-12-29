import { describe, expect, it } from "vitest";
import {
  inputAxis,
  inputPoint,
  project,
  projectPoint,
  validateProjection,
  type Projection,
} from "../../packages/core/src/screen/index.ts";

describe("屏幕坐标投影与量化", () => {
  it("裁剪原点与缩放量化各算一次", () => {
    expect(project(639, 0, 1280, 0, 1600)).toBe(799.375);
    expect(project(10, 10, 100, 500, 200)).toBe(501);
    expect(inputAxis(799.375, 1.25)).toBe(999);
    expect(inputAxis(501, 1)).toBe(501);
    expect(inputPoint({ x: 799.375, y: 449.375 }, 1.25)).toEqual({ x: 999, y: 562 });
  });

  it("越界和非有限输入直接拒绝，绝不钳到边缘", () => {
    for (const i of [-1, 1280]) expect(() => project(i, 0, 1280, 0, 1600)).toThrow("OUTSIDE");
    for (const i of [1.2, NaN, Infinity]) expect(() => project(i, 0, 1280, 0, 1600)).toThrow("GEOMETRY");
    for (const [size, span] of [[0, 100], [-1, 100], [100, 0], [100, -1], [NaN, 100], [100, Infinity]]) {
      expect(() => project(0, 0, size, 0, span)).toThrow("GEOMETRY");
    }
    expect(() => inputAxis(10, 0)).toThrow("GEOMETRY");
    expect(() => inputAxis(10, -1)).toThrow("GEOMETRY");
    expect(() => inputAxis(NaN, 1)).toThrow("GEOMETRY");
    expect(() => inputAxis(10, Infinity)).toThrow("GEOMETRY");
  });

  it("把带裁剪偏移的图内点映射到允许小数的源视口", () => {
    const projection: Projection = {
      content: { x: 16, y: 12, w: 800, h: 450 },
      source: { x: 37.5, y: 24.25, w: 1200, h: 675 },
      unit: "css",
    };
    expect(validateProjection(projection, { w: 832, h: 480 })).toEqual(projection);
    expect(projectPoint({ x: 16, y: 12 }, projection)).toEqual({ x: 38.25, y: 25 });
    expect(projectPoint({ x: 815, y: 461 }, projection)).toEqual({ x: 1236.75, y: 698.5 });
    expect(() => projectPoint({ x: 15, y: 12 }, projection)).toThrow("OUTSIDE");
    expect(() => projectPoint({ x: 816, y: 12 }, projection)).toThrow("OUTSIDE");
  });

  it("图内裁剪矩形必须为整数并完全在图像内，旋转未标定拒绝", () => {
    const valid: Projection = {
      content: { x: 0, y: 0, w: 1280, h: 720 },
      source: { x: 0, y: 0, w: 1600, h: 900 },
      unit: "css",
    };
    expect(() => validateProjection({ ...valid, content: { x: 0.5, y: 0, w: 1280, h: 720 } })).toThrow("GEOMETRY");
    expect(() => validateProjection({ ...valid, content: { x: 1, y: 0, w: 1280, h: 720 } }, { w: 1280, h: 720 }))
      .toThrow("GEOMETRY");
    expect(() => validateProjection({ ...valid, source: { x: 0, y: 0, w: 0, h: 900 } })).toThrow("GEOMETRY");
    expect(() => validateProjection({ ...valid, rotation: 90 }, { w: 1280, h: 720 })).toThrow("ROTATED");
  });

  it("80/100/125/150/200% zoom × 1/1.25/1.5/2 DPR 的边界像素不跳目标", () => {
    const zooms = [0.8, 1, 1.25, 1.5, 2];
    const dprs = [1, 1.25, 1.5, 2];
    const cssSizes = [
      [127, 71],
      [128, 72],
      [719, 403],
      [1280, 720],
      [1599, 899],
      [1919, 1079],
    ] as const;
    let checked = 0;
    for (const [cssWidth, cssHeight] of cssSizes) {
      for (const dpr of dprs) {
        const imageWidth = Math.max(1, Math.round(cssWidth * dpr));
        const imageHeight = Math.max(1, Math.round(cssHeight * dpr));
        const projection: Projection = {
          content: { x: 0, y: 0, w: imageWidth, h: imageHeight },
          source: { x: 0, y: 0, w: cssWidth, h: cssHeight },
          unit: "css",
        };
        validateProjection(projection, { w: imageWidth, h: imageHeight });
        const xs = [0, 1, Math.floor(imageWidth / 3), Math.floor(imageWidth / 2), imageWidth - 2, imageWidth - 1];
        const ys = [0, 1, Math.floor(imageHeight / 3), Math.floor(imageHeight / 2), imageHeight - 2, imageHeight - 1];
        for (const zoom of zooms) {
          for (const x of xs) {
            for (const y of ys) {
              const css = projectPoint({ x, y }, projection);
              const input = inputPoint(css, zoom);
              expect(input.x).toBe(Math.round(css.x * zoom));
              expect(input.y).toBe(Math.round(css.y * zoom));
              expect(Math.abs(input.x / zoom - css.x)).toBeLessThanOrEqual(0.5 / zoom + 1e-12);
              expect(Math.abs(input.y / zoom - css.y)).toBeLessThanOrEqual(0.5 / zoom + 1e-12);
              checked += 1;
            }
          }
        }
      }
    }
    expect(checked).toBeGreaterThan(2000);
  });
});
