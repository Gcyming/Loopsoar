import { describe, expect, it } from "vitest";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  FrameDecoder,
  WINDOWS_OPS,
  encodeFrame,
  isWindowsOp,
  validLength,
} from "../../packages/shell/src/main/screen/windowsProtocol.ts";
import {
  packagedWindowsAgent,
  parseWindowsResolvedTarget,
} from "../../packages/shell/src/main/screen/windowsAgentClient.ts";

describe("Windows 屏幕助手长度帧协议", () => {
  it("空包、超长控制包和非法长度不能进入动作队列，图像上限单独放宽", () => {
    expect([0, -1, 65_537, 4_294_967_295].map((value) => validLength(value, false))).toEqual([
      false,
      false,
      false,
      false,
    ]);
    expect(validLength(65_536, false)).toBe(true);
    expect(validLength(8_388_608, true)).toBe(true);
    expect(validLength(8_388_609, true)).toBe(false);
  });

  it("逐字节拆包与黏包都只按完整帧交付，长度头不匹配立即拒绝", () => {
    const first = encodeFrame({ id: 1, op: "hello" });
    const second = encodeFrame({ id: 2, op: "release" });
    const codec = new FrameDecoder({ maxFrameBytes: 8_388_608 });
    const frames = [];
    const merged = Uint8Array.from([...first, ...second]);
    for (const byte of merged) {
      frames.push(...codec.feed(Uint8Array.of(byte)));
    }
    expect(frames).toEqual([
      { id: 1, op: "hello" },
      { id: 2, op: "release" },
    ]);

    const badLength = new Uint8Array(4);
    new DataView(badLength.buffer).setUint32(0, 8_388_609, true);
    expect(() => new FrameDecoder({ maxFrameBytes: 8_388_608 }).feed(badLength)).toThrow(
      "WINDOWS_FRAME_TOO_LARGE",
    );
  });

  it("只允许固定控制操作，未知 op 与脚本字段不进入协议", () => {
    expect(WINDOWS_OPS).toContain("observe");
    expect(WINDOWS_OPS).toContain("act");
    expect(isWindowsOp("act")).toBe(true);
    expect(isWindowsOp("shell")).toBe(false);
    expect(isWindowsOp("../act")).toBe(false);
  });

  it("解析回包缺少置信度、稳定身份或安全点不在目标框内时拒绝", () => {
    const valid = {
      ref: "#w1",
      role: "button",
      name: "确认",
      x: 20,
      y: 12,
      point: { x: 20, y: 12 },
      box: { left: 10, top: 5, width: 30, height: 20 },
      identity: "rid:1.2",
      confidence: "high",
      enabled: true,
      focused: false,
      password: false,
    };
    expect(parseWindowsResolvedTarget(valid)).toMatchObject(valid);
    expect(() => parseWindowsResolvedTarget({ ...valid, confidence: "guessed" }))
      .toThrow("WINDOWS_RESOLVE_INVALID");
    expect(() => parseWindowsResolvedTarget({ ...valid, point: { x: 40, y: 12 } }))
      .toThrow("WINDOWS_RESOLVE_INVALID");
    expect(() => parseWindowsResolvedTarget({ ...valid, identity: "" }))
      .toThrow("WINDOWS_RESOLVE_INVALID");
  });

  it("原生执行器不调用系统光标移动或全局输入注入 API", () => {
    const source = [
      "windows_agent.cs",
      "windows_agent_native.cs",
      "windows_agent_targeting.cs",
    ].map((file) => fs.readFileSync(
      path.resolve("packages/shell/tools/screen", file),
      "utf8",
    )).join("\n");
    expect(source).not.toMatch(/\b(?:SendInput|SetCursorPos|SetPhysicalCursorPos|mouse_event|keybd_event)\s*\(/);
    expect(source).toContain("PostMessage");
  });

  it("安装包助手按固定资源路径校验协议版本与 SHA-256，缺失或篡改均失败关闭", () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "loopsoar-agent-pack-"));
    const screenDir = path.join(root, "tools", "screen");
    const binary = path.join(screenDir, "windows-agent.exe");
    const manifest = path.join(screenDir, "windows-agent.json");
    try {
      fs.mkdirSync(screenDir, { recursive: true });
      fs.writeFileSync(binary, Buffer.from([0x4d, 0x5a, 1, 2, 3]));
      const sha256 = createHash("sha256").update(fs.readFileSync(binary)).digest("hex");
      fs.writeFileSync(manifest, JSON.stringify({ version: 1, sha256 }), "utf8");
      expect(packagedWindowsAgent(root)).toEqual({ binaryPath: binary, version: 1, sha256 });

      fs.writeFileSync(binary, Buffer.from([0x4d, 0x5a, 9, 9, 9]));
      expect(() => packagedWindowsAgent(root)).toThrow("WINDOWS_AGENT_INTEGRITY");
      fs.writeFileSync(binary, Buffer.from([0x4d, 0x5a, 1, 2, 3]));
      fs.writeFileSync(manifest, JSON.stringify({ version: 2, sha256 }), "utf8");
      expect(() => packagedWindowsAgent(root)).toThrow("WINDOWS_AGENT_PROTOCOL");
      fs.rmSync(manifest);
      expect(() => packagedWindowsAgent(root)).toThrow("WINDOWS_AGENT_MISSING");
    } finally {
      if (path.resolve(root).startsWith(path.resolve(os.tmpdir()) + path.sep)) {
        fs.rmSync(root, { recursive: true, force: true });
      }
    }
  });
});
