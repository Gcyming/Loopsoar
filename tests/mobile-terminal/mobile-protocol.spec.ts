/**
 * WS 协议纯函数测试：6 种客户端帧解析 + 服务端帧编码 + 边界。
 */
import { describe, expect, it } from "vitest";

import {
  encodeTerminalServerMessage,
  parseTerminalClientMessage,
  TERMINAL_PROTOCOL_VERSION,
  TerminalProtocolError,
  type TerminalServerMessage,
} from "loopsoar-mobile-terminal";

function expectCode(raw: string, code: string): void {
  try {
    parseTerminalClientMessage(raw);
    throw new Error("应当抛错：" + raw);
  } catch (err) {
    expect(err).toBeInstanceOf(TerminalProtocolError);
    expect((err as TerminalProtocolError).code).toBe(code);
  }
}

describe("parseTerminalClientMessage", () => {
  it("解析 6 种客户端消息", () => {
    expect(parseTerminalClientMessage('{"type":"terminal.profiles","requestId":"r1"}')).toMatchObject({
      type: "terminal.profiles",
      requestId: "r1",
    });
    expect(
      parseTerminalClientMessage(
        '{"type":"terminal.open","requestId":"r2","profile":"bash","sessionId":"s1","cwd":"/tmp","label":"主终端"}',
      ),
    ).toMatchObject({ type: "terminal.open", profile: "bash", sessionId: "s1", cwd: "/tmp", label: "主终端" });
    expect(parseTerminalClientMessage('{"type":"terminal.input","terminalId":"t1","data":"echo hi\\n"}')).toMatchObject({
      type: "terminal.input",
      terminalId: "t1",
      data: "echo hi\n",
    });
    expect(
      parseTerminalClientMessage('{"type":"terminal.resize","terminalId":"t1","cols":120,"rows":40}'),
    ).toMatchObject({ type: "terminal.resize", cols: 120, rows: 40 });
    expect(parseTerminalClientMessage('{"type":"terminal.close","terminalId":"t1"}')).toMatchObject({
      type: "terminal.close",
      terminalId: "t1",
    });
    expect(parseTerminalClientMessage('{"type":"terminal.close_session","sessionId":"s1"}')).toMatchObject({
      type: "terminal.close_session",
      sessionId: "s1",
    });
  });

  it("支持 Uint8Array 输入", () => {
    const bytes = new TextEncoder().encode('{"type":"terminal.close","terminalId":"t9"}');
    expect(parseTerminalClientMessage(bytes)).toMatchObject({ type: "terminal.close", terminalId: "t9" });
  });

  it("terminal.input 的 data 最多 65536 字符", () => {
    const max = "a".repeat(65_536);
    expect(parseTerminalClientMessage(JSON.stringify({ type: "terminal.input", terminalId: "t1", data: max }))).toMatchObject({
      data: max,
    });
    expectCode(JSON.stringify({ type: "terminal.input", terminalId: "t1", data: max + "a" }), "invalid_payload");
  });

  it("bad_json：非 JSON / 空串", () => {
    expectCode("{", "bad_json");
    expectCode("", "bad_json");
  });

  it("unknown_type：未知 type 优先报 unknown_type", () => {
    expectCode('{"type":"terminal.foo"}', "unknown_type");
    expectCode('{"type":"terminal.openx","profile":"bash"}', "unknown_type");
  });

  it("invalid_payload：字段非法 / 多余字段 / 缺字段", () => {
    expectCode('{"type":"terminal.resize","terminalId":"t1","cols":0,"rows":40}', "invalid_payload");
    expectCode('{"type":"terminal.input","data":"x"}', "invalid_payload");
    expectCode('{"type":"terminal.open","profile":"nope"}', "invalid_payload");
    expectCode('{"type":"terminal.open","profile":"bash","extra":1}', "invalid_payload");
    expectCode("[]", "invalid_payload");
  });

  it("协议版本固定为 1", () => {
    expect(TERMINAL_PROTOCOL_VERSION).toBe(1);
  });
});

describe("encodeTerminalServerMessage", () => {
  it("服务端帧 JSON roundtrip", () => {
    const frames: TerminalServerMessage[] = [
      {
        type: "terminal.profiles",
        profiles: [
          { key: "bash", label: "Bash", command: "bash", available: true },
          { key: "cmd", label: "CMD", command: "cmd.exe", available: false, reason: "not found" },
        ],
      },
      {
        type: "terminal.opened",
        requestId: "r1",
        terminal: {
          terminalId: "term-1",
          sessionId: "s1",
          profile: "bash",
          label: "Bash",
          cwd: "/tmp",
          state: "ready",
          startedAt: 1,
        },
      },
      { type: "terminal.data", terminalId: "term-1", data: "hi\r\n" },
      { type: "terminal.resize_ack", terminalId: "term-1", applied: false, cols: 80, rows: 24 },
      { type: "terminal.exit", terminalId: "term-1", code: 3, signal: null },
      { type: "terminal.error", requestId: "r9", code: "not_found", message: "终端不存在" },
    ];
    for (const frame of frames) {
      expect(JSON.parse(encodeTerminalServerMessage(frame))).toEqual(frame);
    }
  });
});
