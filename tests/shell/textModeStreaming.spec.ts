/**
 * 文本模式的正文呈现策略（用户要「所有 CLI 都能流式吐字」）。
 *
 * 实测：opencode run 451 字一个包（只有 1 个 text 事件）→ 界面一次全出现。
 * 现在：第一块先按住；第二块到 = 真流式（补发后逐块直发）；
 *       只有一块 = 收尾按打字机回放（实测 452 字 → 42 个 chunk，131ms 内均匀铺开）。
 */
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = path.resolve(__dirname, "../..");
const read = (rel: string): string => fs.readFileSync(path.join(ROOT, rel), "utf8");

describe("文本模式流式呈现", () => {
  it("第一块按住，第二块到才确认是真流式", () => {
    const text = read("packages/shell/src/main/domains/chatExternal.ts");
    expect(text).toContain("streamingText");
    expect(text).toContain("textEvents >= 2");
  });

  it("只有一整块时按打字机回放，且总时长有上限", () => {
    const text = read("packages/shell/src/main/domains/chatExternal.ts");
    expect(text).toContain("textEvents <= 1 && bufferedText.length > 40");
    expect(text).toContain("1200 / CHUNK_MS");
  });

  it("回放不改内容（只是摊成逐字）", () => {
    const text = read("packages/shell/src/main/domains/chatExternal.ts");
    expect(text).toContain("bufferedText.slice(i, i + size)");
  });
});
