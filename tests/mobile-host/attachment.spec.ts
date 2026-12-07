/**
 * 图片附件读取：扩展名白名单 + 路径越界 + 大小上限。
 *
 * 这三条都是"看不见的边界"：任何一条漏了，用户要么看到上游 400（却不知道是自己选错文件），
 * 要么把工作区外的文件发给了模型。
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { readImageAttachment } from "../../packages/mobile-host/src/attachment.ts";

let workspaceRoot: string;
let dataDir: string;

beforeEach(() => {
  workspaceRoot = fs.mkdtempSync(path.join(os.tmpdir(), "loopsoar-att-ws-"));
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "loopsoar-att-data-"));
});

afterEach(() => {
  fs.rmSync(workspaceRoot, { recursive: true, force: true });
  fs.rmSync(dataDir, { recursive: true, force: true });
});

describe("图片附件", () => {
  it("工作区内的 png 能读出 base64 与 mime", () => {
    const file = path.join(workspaceRoot, "a.png");
    fs.writeFileSync(file, Buffer.from([0x89, 0x50, 0x4e, 0x47]));
    const result = readImageAttachment({ workspaceRoot, dataDir }, file);
    expect(result).not.toBeNull();
    expect("mime" in result!).toBe(true);
    if (result && "mime" in result) {
      expect(result.mime).toBe("image/png");
      expect(Buffer.from(result.base64, "base64").length).toBe(4);
    }
  });

  it("非图片扩展名被拒绝（不是静默当二进制发出去）", () => {
    const file = path.join(workspaceRoot, "a.exe");
    fs.writeFileSync(file, "MZ");
    const result = readImageAttachment({ workspaceRoot, dataDir }, file);
    expect(result && "error" in result ? result.error : "").toContain("图片格式");
  });

  it("工作区与数据目录之外的路径被拒绝", () => {
    const outside = path.join(os.tmpdir(), "loopsoar-outside-" + Date.now() + ".png");
    fs.writeFileSync(outside, Buffer.from([1, 2, 3]));
    try {
      const result = readImageAttachment({ workspaceRoot, dataDir }, outside);
      expect(result && "error" in result ? result.error : "").toContain("工作区");
    } finally {
      fs.rmSync(outside, { force: true });
    }
  });

  it("数据目录内的图片允许（原生选择器会复制到这里）", () => {
    const dir = path.join(dataDir, "picked");
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, "b.jpg");
    fs.writeFileSync(file, Buffer.from([0xff, 0xd8]));
    const result = readImageAttachment({ workspaceRoot, dataDir }, file);
    expect(result && "mime" in result ? result.mime : "").toBe("image/jpeg");
  });

  it("超过 8MB 被拒绝", () => {
    const file = path.join(workspaceRoot, "big.png");
    fs.writeFileSync(file, Buffer.alloc(9 * 1024 * 1024));
    const result = readImageAttachment({ workspaceRoot, dataDir }, file);
    expect(result && "error" in result ? result.error : "").toContain("8MB");
  });
});
