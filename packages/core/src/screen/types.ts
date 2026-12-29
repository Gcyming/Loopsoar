/** 屏幕操纵公共类型：只描述数据与标识，不依赖 Electron/Node。 */

export type Surface =
  | Readonly<{ kind: "browser"; tabId: string; contentsId: number; nav: number; refs: number }>
  | Readonly<{ kind: "windows"; windowId: string; processBirth: string; topology: number }>;

export type Stamp = Readonly<{
  sessionId: string;
  runId: string;
  revision: number;
  epoch: number;
  scopeId: string;
  surface: Surface;
  geometry: number;
  focus: number;
  policy: number;
  observation: number;
  frame: number;
  capturedMs: number;
}>;

export type Rect = Readonly<{ x: number; y: number; w: number; h: number }>;
export type Point = Readonly<{ x: number; y: number }>;
export type Size = Readonly<{ w: number; h: number }>;

export type Projection = Readonly<{
  content: Rect;
  source: Rect;
  unit: "css" | "physical";
  /** 旋转尚未完成标定时调用方必须显式传入非零值以触发拒绝。 */
  rotation?: number;
}>;

export type Delivery = "not_sent" | "delivered_unverified" | "partial_unknown" | "verified";
export type Outcome = Readonly<{ delivery: Delivery; code: string; evidence: readonly string[] }>;
