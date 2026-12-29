import { createHash } from "node:crypto";
import { performPointProbe } from "../browserPoint.js";
import {
  performTargetPoint,
  type RefRegistry,
  type ScriptRunner,
} from "../../browserAdapter/refs.js";

export type ScreenGroundTarget =
  | { readonly ref: string }
  | { readonly x: number; readonly y: number };

export interface GroundingContext {
  readonly registry: RefRegistry | null;
  readonly run: ScriptRunner;
  readonly viewport: { readonly width: number; readonly height: number };
}

export interface GroundedScreenTarget {
  readonly ok: true;
  readonly point: { readonly x: number; readonly y: number };
  readonly box: { readonly x: number; readonly y: number; readonly w: number; readonly h: number };
  readonly label: string;
  readonly tag: string;
  readonly role: string;
  readonly type?: string;
  readonly editable: boolean;
  readonly multiline: boolean;
  readonly readonly: boolean;
  readonly disabled: boolean;
  readonly focused: boolean;
  readonly focusToken: string;
}

export interface GroundingFailure {
  readonly ok: false;
  readonly code: "OUTSIDE" | "NO_TARGET" | "STALE_REF" | "BLOCKED_BY_OVERLAY" | "AMBIGUOUS" | "SCRIPT_ERROR" | "INVALID_TARGET";
  readonly message: string;
}

export type GroundingResult = GroundedScreenTarget | GroundingFailure;

function withinViewport(
  point: { x: number; y: number },
  viewport: GroundingContext["viewport"],
): boolean {
  return (
    Number.isFinite(point.x) &&
    Number.isFinite(point.y) &&
    Number.isFinite(viewport.width) &&
    Number.isFinite(viewport.height) &&
    viewport.width > 0 &&
    viewport.height > 0 &&
    point.x >= 0 &&
    point.y >= 0 &&
    point.x < viewport.width &&
    point.y < viewport.height
  );
}

function short(value: unknown, max: number): string {
  return typeof value === "string"
    ? value.replace(/[\u0000-\u001f\u007f]+/g, " ").replace(/\s+/g, " ").trim().slice(0, max)
    : "";
}

function hashTarget(value: unknown): string {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex").slice(0, 16);
}

function normalize(
  raw: Record<string, unknown>,
  context: GroundingContext,
): GroundingResult {
  const x = Number(raw.x);
  const y = Number(raw.y);
  const rawBox = raw.box && typeof raw.box === "object"
    ? raw.box as Record<string, unknown>
    : null;
  const boxLeft = rawBox ? Number(rawBox.left) : x - Number(raw.width) / 2;
  const boxTop = rawBox ? Number(rawBox.top) : y - Number(raw.height) / 2;
  const width = rawBox ? Number(rawBox.width) : Number(raw.width);
  const height = rawBox ? Number(rawBox.height) : Number(raw.height);
  if (!withinViewport({ x, y }, context.viewport)) {
    return { ok: false, code: "OUTSIDE", message: "目标落点越出当前视口" };
  }
  if (
    !Number.isFinite(boxLeft) ||
    !Number.isFinite(boxTop) ||
    !Number.isFinite(width) ||
    !Number.isFinite(height) ||
    width <= 0 ||
    height <= 0
  ) {
    return { ok: false, code: "AMBIGUOUS", message: "目标缺少有效几何尺寸" };
  }
  const left = Math.max(0, Math.min(context.viewport.width, boxLeft));
  const top = Math.max(0, Math.min(context.viewport.height, boxTop));
  const right = Math.max(left, Math.min(context.viewport.width, boxLeft + width));
  const bottom = Math.max(top, Math.min(context.viewport.height, boxTop + height));
  if (right <= left || bottom <= top) {
    return { ok: false, code: "OUTSIDE", message: "目标外框不在当前视口内" };
  }
  const tag = short(raw.tag, 24).toLowerCase();
  if (!tag) {
    return { ok: false, code: "AMBIGUOUS", message: "探针无法证明目标元素身份" };
  }
  const role = short(raw.role, 32).toLowerCase() || tag;
  const editable = raw.editable === true;
  const multiline = raw.multiline === true;
  const readonly = raw.readonly === true;
  const disabled = raw.disabled === true;
  const focused = raw.focused === true;
  const type = short(raw.type, 32).toLowerCase();
  // 可编辑区的 text/value 可能含用户私密内容；这里只保留显式标签，绝不透传探针原文。
  const label = editable ? "" : short(raw.text, 80);
  const safe = {
    point: { x, y },
    box: { x: left, y: top, w: right - left, h: bottom - top },
    label,
    tag,
    role,
    ...(type ? { type } : {}),
    editable,
    multiline,
    readonly,
    disabled,
    focused,
    registryGen: context.registry?.gen ?? 0,
  };
  return {
    ok: true,
    point: safe.point,
    box: safe.box,
    label,
    tag,
    role,
    ...(type ? { type } : {}),
    editable,
    multiline,
    readonly,
    disabled,
    focused,
    focusToken: hashTarget(safe),
  };
}

/**
 * 只读定位：只执行一次无副作用的 target-point 或 point-probe 脚本。
 * 不调用 snapshot、不滚动、不聚焦；任何无法证明元素身份或越界的情况都拒绝。
 */
export async function resolveScreenTarget(
  target: ScreenGroundTarget,
  context: GroundingContext,
): Promise<GroundingResult> {
  if ("ref" in target) {
    const result = await performTargetPoint(context.registry, target.ref, context.run, {
      scrollIntoView: false,
    });
    if (!result.ok) {
      const code = result.code === "STALE_REF" ? "STALE_REF" : result.code === "BLOCKED_BY_OVERLAY" ? "BLOCKED_BY_OVERLAY" : "NO_TARGET";
      return { ok: false, code, message: result.message ?? "无法定位引用目标" };
    }
    return normalize(result as unknown as Record<string, unknown>, context);
  }

  if (!withinViewport(target, context.viewport)) {
    return { ok: false, code: "OUTSIDE", message: "目标坐标不在当前视口半开边界内" };
  }
  const probe = await performPointProbe(context.run, target.x, target.y, "css");
  if (!probe.ok) {
    const code = probe.code === "INVALID_ARGS" ? "OUTSIDE" : probe.code === "NO_TARGET" ? "NO_TARGET" : "SCRIPT_ERROR";
    return { ok: false, code, message: probe.message ?? "坐标探针未能证明目标" };
  }
  return normalize(probe as unknown as Record<string, unknown>, context);
}

export function groundingContextWithViewport(
  context: Omit<GroundingContext, "viewport">,
  viewport: GroundingContext["viewport"],
): GroundingContext {
  return { ...context, viewport };
}
