/**
 * 终端 WS 协议：纯函数解析/编码，宿主只做搬运；不依赖 Electron / ws 库。
 */
import { z } from "zod";

import type { TerminalInfo } from "./persistentTerminal.js";
import { PROFILE_KEYS, type ShellAvailability, type ShellKey } from "./shellProfiles.js";

export const TERMINAL_PROTOCOL_VERSION = 1;

const profileEnum = z.enum(PROFILE_KEYS as unknown as [ShellKey, ...ShellKey[]]);

const requestIdSchema = z.string().min(1).max(200).optional();
const terminalIdSchema = z.string().min(1).max(100);
const sessionIdSchema = z.string().min(1).max(200);
const cwdSchema = z.string().min(1).max(1024);
const labelSchema = z.string().min(1).max(100);

const profilesSchema = z.object({ type: z.literal("terminal.profiles"), requestId: requestIdSchema }).strict();

const openSchema = z
  .object({
    type: z.literal("terminal.open"),
    requestId: requestIdSchema,
    profile: profileEnum.optional(),
    sessionId: sessionIdSchema.optional(),
    cwd: cwdSchema.optional(),
    label: labelSchema.optional(),
  })
  .strict();

const inputSchema = z
  .object({ type: z.literal("terminal.input"), terminalId: terminalIdSchema, data: z.string().max(65_536) })
  .strict();

const resizeSchema = z
  .object({
    type: z.literal("terminal.resize"),
    terminalId: terminalIdSchema,
    cols: z.number().int().min(1).max(1000),
    rows: z.number().int().min(1).max(1000),
  })
  .strict();

const closeSchema = z.object({ type: z.literal("terminal.close"), terminalId: terminalIdSchema }).strict();

const closeSessionSchema = z
  .object({ type: z.literal("terminal.close_session"), sessionId: sessionIdSchema })
  .strict();

const pingSchema = z.object({ type: z.literal("ping"), ts: z.number().optional() });

const clientMessageSchema = z.discriminatedUnion("type", [
  pingSchema,
  profilesSchema,
  openSchema,
  inputSchema,
  resizeSchema,
  closeSchema,
  closeSessionSchema,
]);

export type TerminalClientMessage = z.infer<typeof clientMessageSchema>;

export interface TerminalServerProfilesMessage {
  type: "terminal.profiles";
  requestId?: string;
  profiles: ShellAvailability[];
}

export interface TerminalServerOpenedMessage {
  type: "terminal.opened";
  requestId?: string;
  terminal: TerminalInfo;
}

export interface TerminalServerDataMessage {
  type: "terminal.data";
  terminalId: string;
  data: string;
}

export interface TerminalServerStateMessage {
  type: "terminal.state";
  terminal: TerminalInfo;
}

export interface TerminalServerExitMessage {
  type: "terminal.exit";
  terminalId: string;
  code: number | null;
  signal?: string | null;
}

export interface TerminalServerResizeAckMessage {
  type: "terminal.resize_ack";
  terminalId: string;
  applied: boolean;
  cols: number;
  rows: number;
}

export interface TerminalServerHistoryMessage {
  type: "terminal.history";
  terminalId: string;
  data: string;
}

export interface TerminalServerErrorMessage {
  type: "terminal.error";
  requestId?: string;
  code: string;
  message: string;
}

export type TerminalServerMessage =
  | TerminalServerProfilesMessage
  | TerminalServerOpenedMessage
  | TerminalServerDataMessage
  | TerminalServerStateMessage
  | TerminalServerExitMessage
  | TerminalServerResizeAckMessage
  | TerminalServerHistoryMessage
  | TerminalServerErrorMessage;

export type TerminalProtocolErrorCode = "bad_json" | "unknown_type" | "invalid_payload";

export class TerminalProtocolError extends Error {
  constructor(
    public readonly code: TerminalProtocolErrorCode,
    message: string,
  ) {
    super(message);
    this.name = "TerminalProtocolError";
  }
}

const KNOWN_TYPES = new Set<string>([
  // 心跳：客户端（useHostSocket）统一每 20s 发一条。终端 socket 与内核 socket 共用同一个
  // 前端实现，若不认它就会把正常心跳当协议错误打到屏幕上（"未知终端消息类型：ping"）。
  "ping",
  "terminal.profiles",
  "terminal.open",
  "terminal.input",
  "terminal.resize",
  "terminal.close",
  "terminal.close_session",
]);

/** 解析客户端帧：非法 JSON / 未知 type / 字段不合法都抛 TerminalProtocolError。 */
export function parseTerminalClientMessage(raw: string | Uint8Array): TerminalClientMessage {
  let decoded: unknown;
  try {
    const text = typeof raw === "string" ? raw : new TextDecoder("utf-8").decode(raw);
    decoded = JSON.parse(text);
  } catch (err) {
    throw new TerminalProtocolError(
      "bad_json",
      `无法解析终端消息 JSON：${err instanceof Error ? err.message : String(err)}`,
    );
  }
  if (decoded && typeof decoded === "object" && "type" in decoded) {
    const type = (decoded as { type?: unknown }).type;
    if (typeof type === "string" && !KNOWN_TYPES.has(type)) {
      throw new TerminalProtocolError("unknown_type", `未知终端消息类型：${type}`);
    }
  }
  const result = clientMessageSchema.safeParse(decoded);
  if (!result.success) {
    const issue = result.error.issues[0];
    const where = issue?.path.length ? `（字段 ${issue.path.join(".")}）` : "";
    throw new TerminalProtocolError("invalid_payload", `终端消息不合法${where}：${issue?.message ?? "未知错误"}`);
  }
  return result.data as TerminalClientMessage;
}

/** 编码服务端帧（JSON 文本）。 */
export function encodeTerminalServerMessage(message: TerminalServerMessage): string {
  return JSON.stringify(message);
}
