/**
 * 本地假上游（OpenAI 兼容，非流式 JSON 回包）：给内核评测/CI 一个**确定性**的真 HTTP 对端。
 *
 * 为什么需要它：`createOpenAiClient` 的网络路径（请求体、鉴权头、非流式兜底、工具调用解析）
 * 在单测里永远是 mock 出来的。用真 HTTP 打一遍才能真正验证「引擎 + 传输 + 停止条件」。
 *
 * 行为（看请求里最后一次 user 消息）：
 *   · 含「读/文件/read」且还没有工具结果 → 返回一次 file_read 调用；
 *   · 有工具结果 → 返回带「已完成」的最终文字（GoalRunner 据此收束）。
 *
 * 用法：node node_modules/tsx/dist/cli.mjs scripts/fake-openai.ts [--port=4319]
 */
import { createServer } from "node:http";

const args = process.argv.slice(2);
const portFlag = args.find((arg) => arg.startsWith("--port="));
const port = portFlag ? Number(portFlag.slice("--port=".length)) : 4319;

interface ChatMessage {
  role?: string;
  content?: unknown;
  tool_calls?: Array<{ id?: string; function?: { name?: string; arguments?: string } }>;
}

function textOf(message: ChatMessage): string {
  if (typeof message.content === "string") return message.content;
  if (Array.isArray(message.content)) {
    return message.content
      .map((part) => (part && typeof part === "object" ? String((part as { text?: unknown }).text ?? "") : ""))
      .join("");
  }
  return "";
}

const server = createServer((req, res) => {
  if (req.method !== "POST") {
    res.writeHead(405).end("method not allowed");
    return;
  }
  const chunks: Buffer[] = [];
  req.on("data", (chunk: Buffer) => chunks.push(chunk));
  req.on("end", () => {
    let body: { messages?: ChatMessage[] } = {};
    try {
      body = JSON.parse(Buffer.concat(chunks).toString("utf8")) as typeof body;
    } catch {
      body = {};
    }
    const messages = body.messages ?? [];
    const lastUser = [...messages].reverse().find((message) => message.role === "user");
    const userText = lastUser ? textOf(lastUser) : "";
    const hasToolResult = messages.some((message) => message.role === "tool");
    const wantsTool = /读|文件|read/i.test(userText) && !hasToolResult;

    const message = wantsTool
      ? {
          role: "assistant",
          content: "",
          tool_calls: [
            {
              id: "call_fixture_1",
              type: "function",
              function: { name: "file_read", arguments: JSON.stringify({ path: "README.md", limit: 200 }) },
            },
          ],
        }
      : { role: "assistant", content: hasToolResult ? "已读取文件，任务已完成。" : "收到任务，正在处理。" };

    const payload = {
      id: "chatcmpl-fake",
      object: "chat.completion",
      model: "fake",
      choices: [{ index: 0, message, finish_reason: wantsTool ? "tool_calls" : "stop" }],
      usage: { prompt_tokens: 32, completion_tokens: 8, total_tokens: 40 },
    };
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify(payload));
  });
});

server.listen(port, "127.0.0.1", () => {
  process.stdout.write(`fake-openai listening on http://127.0.0.1:${port}\n`);
});
