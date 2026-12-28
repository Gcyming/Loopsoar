import { describe, expect, it } from "vitest";
import {
  attachedPanelBorderRadius,
  attachedTriggerCornerClasses,
  computeAttachedGeometry,
  sameAttachedGeometry,
} from "../../packages/ui/src/attachedGeometry.ts";

describe("attached geometry · per-corner rounding", () => {
  it("same-width panel below: both joined edges are square", () => {
    const geometry = computeAttachedGeometry("bottom-start", { left: 100, right: 180 }, { left: 100, right: 180 });
    expect(geometry.panel).toEqual({ topLeft: true, topRight: true, bottomLeft: false, bottomRight: false });
    expect(geometry.trigger).toEqual({ topLeft: false, topRight: false, bottomLeft: true, bottomRight: true });
    expect(attachedPanelBorderRadius(geometry)).toBe("0px 0px 8px 8px");
    expect(attachedTriggerCornerClasses(geometry)).toBe("is-joined-bottom-left is-joined-bottom-right");
  });

  it("wider panel aligned start: only the overlapped top corner loses radius", () => {
    const geometry = computeAttachedGeometry("bottom-start", { left: 100, right: 180 }, { left: 100, right: 340 });
    expect(geometry.panel).toEqual({ topLeft: true, topRight: false, bottomLeft: false, bottomRight: false });
    expect(attachedPanelBorderRadius(geometry)).toBe("0px 8px 8px 8px");
    expect(attachedTriggerCornerClasses(geometry)).toBe("is-joined-bottom-left is-joined-bottom-right");
  });

  it("wider panel aligned end: overhanging left corner stays rounded", () => {
    const geometry = computeAttachedGeometry("bottom-end", { left: 300, right: 380 }, { left: 120, right: 380 });
    expect(geometry.panel).toEqual({ topLeft: false, topRight: true, bottomLeft: false, bottomRight: false });
    expect(attachedPanelBorderRadius(geometry)).toBe("8px 0px 8px 8px");
  });

  it("panel above: joined corners move to the bottom edge of the panel", () => {
    const geometry = computeAttachedGeometry("top-start", { left: 100, right: 180 }, { left: 100, right: 340 });
    expect(geometry.panel).toEqual({ topLeft: false, topRight: false, bottomLeft: true, bottomRight: false });
    expect(geometry.trigger).toEqual({ topLeft: true, topRight: true, bottomLeft: false, bottomRight: false });
    expect(attachedPanelBorderRadius(geometry)).toBe("8px 8px 8px 0px");
    expect(attachedTriggerCornerClasses(geometry)).toBe("is-joined-top-left is-joined-top-right");
  });

  it("tolerates subpixel layout rounding but not a real gap", () => {
    const nearlyFlush = computeAttachedGeometry("bottom-start", { left: 100, right: 180 }, { left: 100, right: 180.6 });
    expect(nearlyFlush.panel.topRight).toBe(true);
    const gap = computeAttachedGeometry("bottom-start", { left: 100, right: 180 }, { left: 100, right: 181 });
    expect(gap.panel.topRight).toBe(false);
  });

  it("compares geometry by value and handles missing geometry", () => {
    const a = computeAttachedGeometry("bottom-start", { left: 100, right: 180 }, { left: 100, right: 340 });
    const b = computeAttachedGeometry("bottom-start", { left: 100, right: 180 }, { left: 100, right: 340 });
    expect(sameAttachedGeometry(a, b)).toBe(true);
    expect(sameAttachedGeometry(a, null)).toBe(false);
    expect(sameAttachedGeometry(null, null)).toBe(true);
    expect(attachedPanelBorderRadius(null)).toBe("8px");
    expect(attachedTriggerCornerClasses(null)).toBe("");
  });
});
