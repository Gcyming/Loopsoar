/**
 * 恢复与 R4 续号：中断会话启动即收束、恢复事件落盘、重启后 turn 从 journal 继续而不是回到 1。
 *
 * 这是 Lead 指定的必测链路：kernel.session(id, journal 事件) 的 R4 透传 / 启动重放后的续号。
 */
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { INTERRUPTED_REASON, TOOL_OUTCOME_UNKNOWN } from "loopsoar-core/engine";
import { MockLlmClient } from "loopsoar-core/llm";
import { api, seedJournal, startHost, stopHost, waitForEvent, type SeedEvent } from "./helpers.ts";

function readJournalLines(dataDir: string, sessionId: string): any[] {
  const file = path.join(dataDir, "runs", sessionId + ".jsonl");
  return fs
    .readFileSync(file, "utf8")
    .split("\n")
    .filter((line) => line.trim().length > 0)
    .map((line) => JSON.parse(line));
}

const INTERRUPTED: SeedEvent[] = [
  { seq: 1, type: "turn/start", data: { userText: "继续" }, turn: 1, step: 0 },
  { seq: 2, type: "assistant/delta", data: { text: "正在执行" }, turn: 1, step: 1 },
  { seq: 3, type: "tool/call", data: { toolCallId: "c1", toolName: "ops_bash", args: { command: "echo hi" } }, turn: 1, step: 1 },
];

const COMPLETE: SeedEvent[] = [
  { seq: 1, type: "turn/start", data: { userText: "第一轮" }, turn: 1, step: 0 },
  { seq: 2, type: "assistant/delta", data: { text: "答复" }, turn: 1, step: 1 },
  {
    seq: 3,
    type: "turn/end",
    data: { status: "done", reason: "完成", finalText: "答复", usage: { rounds: 1, toolCalls: 0, totalTokens: 2, wallClockMs: 3 } },
    turn: 1,
  },
];

describe("mobile-host 恢复与续号", () => {
  it("半轮会话：启动补 tool/result(unknown) + turn/end(aborted)，并落盘；重启不重复恢复", async () => {
    const dataDir = fs.mkdtempSync(path.join("/tmp", "loopsoar-recover-"));
    const workspaceRoot = fs.mkdtempSync(path.join("/tmp", "loopsoar-recover-ws-"));
    const llm = new MockLlmClient();
    llm.addScript([{ kind: "text", text: "好的" }, { kind: "done" }]);
    try {
      const first = await startHost({ dataDir, workspaceRoot, seed: (dir) => seedJournal(dir, "s1", INTERRUPTED) });
      try {
        expect(first.host.recovery).toEqual({ checked: 1, recovered: 1, appended: 2, failed: 0 });

        const res = await api(first.url, "/api/events?sessionId=s1", { token: first.token });
        const events = res.json.events as any[];
        expect(events.map((event) => event.type)).toEqual([
          "turn/start",
          "assistant/delta",
          "tool/call",
          "tool/result",
          "turn/end",
        ]);
        const toolResult = events[3];
        expect(toolResult.data.toolCallId).toBe("c1");
        expect(toolResult.data.result.ok).toBe(false);
        expect(toolResult.data.result.error).toBe(TOOL_OUTCOME_UNKNOWN);
        expect(toolResult.step).toBe(1);
        const end = events[4];
        expect(end.data).toMatchObject({ status: "aborted", reason: INTERRUPTED_REASON, finalText: "正在执行" });

        // 投影已经收束（不是永远 running）
        const view = await api(first.url, "/api/view?sessionId=s1", { token: first.token });
        expect(view.json.view).toMatchObject({ status: "aborted", turn: 1, finalText: "正在执行" });

        // 恢复事件必须写回磁盘，否则下次启动会重复恢复
        expect(readJournalLines(dataDir, "s1").map((event) => event.type)).toEqual([
          "turn/start",
          "assistant/delta",
          "tool/call",
          "tool/result",
          "turn/end",
        ]);
        expect(first.host.runLog.read("s1").events).toHaveLength(5);
      } finally {
        await first.host.close();
      }

      // 重启：已收束 → 不再恢复；轮次从 journal 续到 2（R4）
      const second = await startHost({ dataDir, workspaceRoot, llm });
      try {
        expect(second.host.recovery).toEqual({ checked: 1, recovered: 0, appended: 0, failed: 0 });
        const lastSeq = (await api(second.url, "/api/events?sessionId=s1", { token: second.token })).json.lastSeq;
        expect(lastSeq).toBe(5);

        const send = await api(second.url, "/api/chat/send", {
          token: second.token,
          body: { sessionId: "s1", message: "继续吧" },
        });
        expect(send.status).toBe(202);
        expect(send.json.turn).toBe(2);

        const end = await waitForEvent(second.host, "s1", (event) => event.type === "turn/end" && event.turn === 2);
        expect((end.data as any).finalText).toBe("好的");
        const view = await api(second.url, "/api/view?sessionId=s1", { token: second.token });
        expect(view.json.view).toMatchObject({ turn: 2, status: "done", finalText: "好的" });
      } finally {
        await stopHost(second);
      }
    } finally {
      fs.rmSync(dataDir, { recursive: true, force: true });
      fs.rmSync(workspaceRoot, { recursive: true, force: true });
    }
  });

  it("干净收束会话：重启后投影保留，下一轮从 2 开始（不出现两个 turn=1）", async () => {
    const dataDir = fs.mkdtempSync(path.join("/tmp", "loopsoar-complete-"));
    const workspaceRoot = fs.mkdtempSync(path.join("/tmp", "loopsoar-complete-ws-"));
    const llm = new MockLlmClient();
    llm.addScript([{ kind: "text", text: "第二轮答复" }, { kind: "done" }]);
    try {
      const first = await startHost({ dataDir, workspaceRoot, seed: (dir) => seedJournal(dir, "done1", COMPLETE) });
      try {
        expect(first.host.recovery.recovered).toBe(0);
        const view = await api(first.url, "/api/view?sessionId=done1", { token: first.token });
        expect(view.json.view).toMatchObject({ status: "done", turn: 1, finalText: "答复" });
      } finally {
        await first.host.close();
      }

      const second = await startHost({ dataDir, workspaceRoot, llm });
      try {
        const send = await api(second.url, "/api/chat/send", {
          token: second.token,
          body: { sessionId: "done1", message: "第二轮" },
        });
        expect(send.status).toBe(202);
        expect(send.json.turn).toBe(2);
        const end = await waitForEvent(second.host, "done1", (event) => event.type === "turn/end" && event.turn === 2);
        expect((end.data as any).finalText).toBe("第二轮答复");
      } finally {
        await stopHost(second);
      }
    } finally {
      fs.rmSync(dataDir, { recursive: true, force: true });
      fs.rmSync(workspaceRoot, { recursive: true, force: true });
    }
  });
});
