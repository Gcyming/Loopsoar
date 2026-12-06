/**
 * P0 回归：会话历史必须来自磁盘 journal，而不是容量有限的 EventLog。
 *
 * 为什么要这条用例：评审的两条 P0 都是「跑久了才出现」——12 轮之后模型「失忆」，
 * 而且没有任何报错。这里用极小的 eventCapacity 把「环形缓冲被裁剪」变成确定事实，
 * 再用一个会记账的假 LLM 断言「第 12 轮请求里仍然带着第 1 轮的用户文本」。
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { LlmChunk, LlmClient, LlmRequest } from "loopsoar-core/llm";
import { createMobileHost, type MobileHost } from "../../packages/mobile-host/src/server.js";

const TEMP_DIRS: string[] = [];

function tempDir(tag: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "loopsoar-" + tag + "-"));
  TEMP_DIRS.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of TEMP_DIRS.splice(0)) {
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {
      // Windows 上偶尔会被句柄占用：留给系统清理
    }
  }
});

/** 记账用假 LLM：记录每次请求里的全部 user 文本，然后吐 60 个片段。 */
class RecordingLlm implements LlmClient {
  readonly userTexts: string[][] = [];

  async *invoke(req: LlmRequest): AsyncGenerator<LlmChunk> {
    this.userTexts.push(
      req.messages
        .filter((message) => message.role === "user")
        .map((message) => (typeof message.content === "string" ? message.content : "")),
    );
    for (let index = 0; index < 60; index += 1) {
      yield { type: "text", text: `片段${index}。` };
    }
    yield { type: "done" };
  }
}

function buildHost(llm: LlmClient): { host: MobileHost } {
  const dataDir = tempDir("data");
  const workspace = tempDir("ws");
  const host = createMobileHost({
    dataDir,
    workspaceRoot: workspace,
    llm,
    token: "test-token-0123456789abcdef012345",
    // 故意把容量压到 24：一轮对话的事件数（turn/start + 多条 delta + turn/end + progress）
    // 就已经超过它，缓冲必然被裁剪——这把「跑久了才失忆」变成确定事实。
    eventCapacity: 24,
  });
  return { host };
}

describe("移动端会话历史（P0）", () => {
  it("环形缓冲被裁剪后，第 12 轮请求仍带着第 1 轮的用户文本", async () => {
    const llm = new RecordingLlm();
    const { host } = buildHost(llm);

    for (let round = 1; round <= 12; round += 1) {
      await host.chat.stream({ message: `第${round}个问题：请记住这个编号`, sessionId: "s-history" });
    }

    // 前提检查：内存日志确实被裁剪过（否则这条用例证明不了任何事）
    expect(host.kernel.log.retainedFrom()).toBeGreaterThan(1);
    // 核心断言：最后一轮请求仍包含第 1 轮的用户文本
    const last = llm.userTexts[llm.userTexts.length - 1] ?? [];
    expect(last.some((text) => text.includes("第1个问题"))).toBe(true);
    // 且 12 轮的用户文本一条不少（不是被裁剪后剩下的两三条）。
    // 用集合而不是长度：同一轮里引擎可能追加一次内部调用，历史条数会比轮数多 1。
    for (let round = 1; round <= 12; round += 1) {
      expect(last.some((text) => text.includes(`第${round}个问题`))).toBe(true);
    }

    await host.close();
  }, 60_000);

  it("/api/view 返回磁盘全量投影，而不是被裁剪的内核投影", async () => {
    const llm = new RecordingLlm();
    const { host } = buildHost(llm);
    for (let round = 1; round <= 6; round += 1) {
      await host.chat.stream({ message: `第${round}轮`, sessionId: "s-view" });
    }
    expect(host.kernel.log.retainedFrom()).toBeGreaterThan(1);

    const body = await new Promise<{ view: { turn: number } | null }>((resolve) => {
      host.httpServer.listen(0, "127.0.0.1", () => {
        const address = host.httpServer.address();
        const port = typeof address === "object" && address ? address.port : 0;
        void fetch(`http://127.0.0.1:${port}/api/view?sessionId=s-view`, {
          headers: { authorization: "Bearer test-token-0123456789abcdef012345" },
        })
          .then((response) => response.json())
          .then((payload) => resolve(payload as { view: { turn: number } | null }))
          .catch(() => resolve({ view: null }));
      });
    });
    expect(body.view?.turn).toBe(6);
    await host.close();
  }, 60_000);
});
