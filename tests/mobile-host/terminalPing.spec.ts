/**
 * 终端协议认 ping（真机报错："未知终端消息类型：ping"）。
 *
 * 根因：前端 useHostSocket 每 20s 发一条心跳，内核 socket 与终端 socket 共用同一个客户端，
 * 而终端协议的白名单里没有 ping —— 正常心跳被当成协议错误打到用户屏上。
 */
import { describe, expect, it } from "vitest";
import { parseTerminalClientMessage } from "../../packages/mobile-terminal/src/protocol.ts";

describe("终端协议", () => {
  it("接受 ping 心跳", () => {
    const message = parseTerminalClientMessage(JSON.stringify({ type: "ping", ts: 1 }));
    expect(message.type).toBe("ping");
  });

  it("仍然拒绝真正未知的类型", () => {
    expect(() => parseTerminalClientMessage(JSON.stringify({ type: "wat" }))).toThrow(/未知终端消息类型/);
  });
});
