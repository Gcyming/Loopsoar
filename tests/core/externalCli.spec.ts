/**
 * 外部 CLI 适配层：参数拼装 / 输出解析 / 探测（纯函数）。
 *
 * 这组断言钉住的是「各家 CLI 的调用形状」和「解析器的兜底策略」——
 * 两者都是随版本漂移的高危面，必须有测试兜住。
 */
import { describe, expect, it } from "vitest";
import {
  buildExternalCliCommand,
  createParseState,
  parseExternalCliLine,
  probeExternalClis,
} from "../../packages/core/src/externalCli/index.ts";

function argsOf(kind: Parameters<typeof buildExternalCliCommand>[0]["kind"], extra: Record<string, unknown> = {}) {
  const command = buildExternalCliCommand(
    { kind, prompt: "解释这段代码", cwd: "/repo", ...extra } as Parameters<typeof buildExternalCliCommand>[0],
    { platform: "linux", resolvedBin: "/usr/bin/" + kind },
  );
  return command.args;
}

describe("外部 CLI 参数拼装", () => {
  it("claude 走 -p + stream-json（必须带 --verbose）", () => {
    const args = argsOf("claude");
    expect(args).toContain("-p");
    expect(args).toContain("解释这段代码");
    expect(args).toContain("--output-format");
    expect(args).toContain("stream-json");
    // Claude Code 拒绝「stream-json 但不 verbose」的组合，少了它整条链路直接失败。
    expect(args).toContain("--verbose");
  });

  it("提示词是独立 argv 元素，不会被拼进命令字符串", () => {
    const evil = "a\"; rm -rf / #";
    const args = argsOf("claude", { prompt: evil });
    expect(args).toContain(evil);
    expect(args.filter((item) => item.includes(evil))).toHaveLength(1);
  });

  it("codex 用 exec 子命令；带 resume 时切成 exec resume", () => {
    expect(argsOf("codex")[0]).toBe("exec");
    const resumed = argsOf("codex", { resumeSessionId: "s-1" });
    expect(resumed[1]).toBe("resume");
    expect(resumed).toContain("s-1");
  });

  it("opencode 用 run --format json，并支持 -s / -m", () => {
    const args = argsOf("opencode", { model: "anthropic/claude", resumeSessionId: "ses_1" });
    expect(args[0]).toBe("run");
    expect(args).toContain("json");
    expect(args).toContain("ses_1");
    expect(args).toContain("anthropic/claude");
  });

  it("hermes 用 -z 单次执行", () => {
    expect(argsOf("hermes")[0]).toBe("-z");
  });

  it("自定义命令按模板展开，{prompt} 替换保留为单个元素", () => {
    const args = argsOf("custom", { customArgs: ["--task", "{prompt}"] });
    expect(args).toEqual(["--task", "解释这段代码"]);
  });

  it("Windows 上的 .cmd 经由 cmd.exe 启动（Node 不允许直接 spawn 批处理）", () => {
    const command = buildExternalCliCommand(
      { kind: "claude", prompt: "hi", cwd: "C:/repo" },
      { platform: "win32", resolvedBin: "C:/Users/me/AppData/Roaming/npm/claude.cmd", comspec: "C:/Windows/system32/cmd.exe" },
    );
    expect(command.command).toContain("cmd.exe");
    expect(command.args.slice(0, 3)).toEqual(["/d", "/s", "/c"]);
    expect(command.args).toContain("C:/Users/me/AppData/Roaming/npm/claude.cmd");
  });
});

describe("外部 CLI 输出解析", () => {
  it("claude stream_event 的 text_delta 变成增量正文", () => {
    const state = createParseState();
    const events = parseExternalCliLine(
      "claude",
      JSON.stringify({ type: "stream_event", event: { type: "content_block_delta", delta: { type: "text_delta", text: "你好" } } }),
      state,
    );
    expect(events).toEqual([{ type: "text", text: "你好" }]);
    expect(state.sawDelta).toBe(true);
  });

  it("已有增量时 assistant 整块不再重复输出", () => {
    const state = createParseState();
    parseExternalCliLine(
      "claude",
      JSON.stringify({ type: "stream_event", event: { type: "content_block_delta", delta: { type: "text_delta", text: "前半" } } }),
      state,
    );
    const events = parseExternalCliLine(
      "claude",
      JSON.stringify({ type: "assistant", message: { content: [{ type: "text", text: "前半后半" }] } }),
      state,
    );
    expect(events).toEqual([]);
  });

  it("claude result 事件给出 finalText 与 done", () => {
    const events = parseExternalCliLine(
      "claude",
      JSON.stringify({ type: "result", subtype: "success", result: "完整答案", session_id: "abc" }),
      createParseState(),
    );
    expect(events.some((event) => event.type === "done")).toBe(true);
    expect(events.some((event) => event.type === "session" && event.sessionId === "abc")).toBe(true);
  });

  it("纯文本 CLI（hermes）整行就是正文", () => {
    const events = parseExternalCliLine("hermes", "这是 hermes 的输出", createParseState());
    expect(events).toEqual([{ type: "text", text: "这是 hermes 的输出\n" }]);
  });

  it("看着像 JSON 但解析失败时退化为正文，而不是丢内容", () => {
    const events = parseExternalCliLine("claude", "{坏掉的 json", createParseState());
    expect(events[0]?.type).toBe("text");
  });

  it("未知结构的 JSON 会尝试常见文本字段（兼容新版本）", () => {
    const events = parseExternalCliLine("claude", JSON.stringify({ type: "brand_new", text: "兜底文本" }), createParseState());
    expect(events).toEqual([{ type: "text", text: "兜底文本" }]);
  });

  it("空行与纯元数据行不产生事件", () => {
    const state = createParseState();
    expect(parseExternalCliLine("claude", "", state)).toEqual([]);
    expect(parseExternalCliLine("claude", JSON.stringify({ type: "system", subtype: "init" }), state)).toEqual([]);
  });
});

describe("外部 CLI 探测", () => {
  it("按 PATH 命中情况标记 available，custom 永远可用", () => {
    const result = probeExternalClis({ which: (bin) => (bin === "claude" ? "/usr/bin/claude" : null) });
    const claude = result.find((item) => item.kind === "claude");
    const codex = result.find((item) => item.kind === "codex");
    const custom = result.find((item) => item.kind === "custom");
    expect(claude?.available).toBe(true);
    expect(claude?.path).toBe("/usr/bin/claude");
    expect(codex?.available).toBe(false);
    expect(custom?.available).toBe(true);
  });
});
