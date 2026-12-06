/**
 * 终端 WS 帧的客户端编码。
 *
 * 形状与 packages/mobile-terminal/src/protocol.ts（zod 单源）逐字段对齐；
 * 运行时不 import 该包（exports 指向 dist，浏览器 bundle 不应耦合构建时序），
 * 漂移由测试交叉校验兜住：tests/mobile-ui/mobile-terminalApi.spec.ts 用产地的
 * parseTerminalClientMessage 解析本文件编码出的每一帧。
 *
 * 服务端帧解析已移到 api/frames.ts（内核/审批/终端共用一个入口），此文件只负责
 * 客户端 → 宿主的编码，以及 xterm 按键串的发送/回显归一。
 */

/** 单帧 input 的协议上限（protocol.ts:33 data ≤ 65536）。 */
export const TERMINAL_INPUT_MAX = 65_536;
/** resize 的合法区间（protocol.ts:36-43）。 */
export const TERMINAL_SIZE_MAX = 1000;

export type TerminalOpenRequest = {
  requestId?: string;
  profile?: string;
  sessionId?: string;
  cwd?: string;
  label?: string;
};

/** xterm onData 的按键串 → 发送行归一：回车统一 \r\n → \n（引擎 normalizeInput 亦归一，双保险）。 */
export function normalizeInputForSend(data: string): string {
  return data.replace(/\r/g, "\n");
}

/** 本地回显串：发送侧已把 \r 归一成 \n，回显同样用 \n 保持与远端一致。 */
export function echoForInput(data: string): string {
  return data.replace(/\r/g, "\n");
}

function clampSize(value: number): number {
  if (!Number.isFinite(value)) return 1;
  return Math.min(TERMINAL_SIZE_MAX, Math.max(1, Math.floor(value)));
}

export function encodeTerminalProfiles(requestId?: string): string {
  return JSON.stringify({ type: "terminal.profiles", ...(requestId ? { requestId } : {}) });
}

export function encodeTerminalOpen(request: TerminalOpenRequest): string {
  return JSON.stringify({
    type: "terminal.open",
    ...(request.requestId ? { requestId: request.requestId } : {}),
    ...(request.profile ? { profile: request.profile } : {}),
    ...(request.sessionId ? { sessionId: request.sessionId } : {}),
    ...(request.cwd ? { cwd: request.cwd } : {}),
    ...(request.label ? { label: request.label } : {}),
  });
}

export function encodeTerminalInput(terminalId: string, data: string): string {
  return JSON.stringify({ type: "terminal.input", terminalId, data: data.slice(0, TERMINAL_INPUT_MAX) });
}

/**
 * 大块粘贴按协议上限切片：返回完整帧数组（每片一条 terminal.input）。
 * 空输入返回空数组；引擎侧 data 上限 65536 字符（protocol.ts:33）。
 */
export function encodeTerminalInputChunks(terminalId: string, data: string): string[] {
  if (!data) return [];
  const frames: string[] = [];
  for (let offset = 0; offset < data.length; offset += TERMINAL_INPUT_MAX) {
    frames.push(encodeTerminalInput(terminalId, data.slice(offset, offset + TERMINAL_INPUT_MAX)));
  }
  return frames;
}

export function encodeTerminalResize(terminalId: string, cols: number, rows: number): string {
  return JSON.stringify({ type: "terminal.resize", terminalId, cols: clampSize(cols), rows: clampSize(rows) });
}

export function encodeTerminalClose(terminalId: string): string {
  return JSON.stringify({ type: "terminal.close", terminalId });
}

export function encodeTerminalCloseSession(sessionId: string): string {
  return JSON.stringify({ type: "terminal.close_session", sessionId });
}
