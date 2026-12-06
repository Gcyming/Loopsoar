/**
 * Windows / Fish 家族协议级 mock 测试（Linux 上无法真跑 cmd/powershell/pwsh）。
 * 做法：只把 ShellProfile 的 command/args 换成 node + fixtures/fake-shell.mjs，
 * 引擎与终端管理器完全不改 —— 证明平台差异确实被收敛在 profile 层。
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  createShellProfileRegistry,
  ExecEngine,
  TerminalManager,
  type ShellProfile,
} from "loopsoar-mobile-terminal";

const fixture = path.join(process.cwd(), "tests/mobile-terminal/fixtures/fake-shell.mjs");

function mockProfiles(encoding: "gbk" | "utf8") {
  return {
    command: process.execPath,
    probeArgs: [fixture, "--probe"],
    execArgs: (command: string): string[] => [fixture, "--exec", encoding, command],
    persistentArgs: [fixture, "--persistent", encoding],
  };
}

const overrides: Partial<Record<"cmd" | "powershell" | "pwsh" | "fish", Partial<ShellProfile>>> = {
  cmd: mockProfiles("gbk"),
  powershell: mockProfiles("utf8"),
  pwsh: mockProfiles("utf8"),
  fish: mockProfiles("utf8"),
};

let root: string;

beforeEach(() => {
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "loopsoar-winmock-")));
});

afterEach(() => {
  fs.rmSync(root, { recursive: true, force: true });
});

function makeRegistry() {
  return createShellProfileRegistry({ baseEnv: process.env, overrides });
}

describe("profile 探测（mock 载体）", () => {
  it("cmd / powershell / pwsh / fish 全部探测可用", async () => {
    const registry = makeRegistry();
    for (const key of ["cmd", "powershell", "pwsh", "fish"] as const) {
      const result = await registry.detect(key);
      expect(result.available, key + "：" + (result.reason ?? "")).toBe(true);
    }
  });

  it("ComSpec 环境变量命中时默认 shell 为 cmd（探测层全可用、不改 profile 命令）", async () => {
    // mock 限制说明：defaultProfile 用 profile.command 的 basename 去匹配 ComSpec/SHELL；
    // overrides 会把 command 换成 node，故本用例改用 probe 桩让全部内置 profile 可用。
    const registry = createShellProfileRegistry({
      baseEnv: { ComSpec: "C:\\Windows\\system32\\cmd.exe" },
      probe: async () => ({ ok: true }),
    });
    expect((await registry.defaultProfile())?.key).toBe("cmd");
  });
});

describe("ExecEngine 走 profile 层（不改引擎）", () => {
  it("cmd：GBK 输出被正确解码 + CRLF 保留", async () => {
    const engine = new ExecEngine({ rootDir: root, shellRegistry: makeRegistry() });
    try {
      const result = await engine.run({ sessionId: "s1", command: "gbk-sample", profile: "cmd" });
      expect(result.ok).toBe(true);
      expect(result.profile).toBe("cmd");
      expect(result.content).toContain("中文输出");
      expect(result.content).toContain("\r\n");
    } finally {
      engine.dispose();
    }
  });

  it("cmd：非零退出码原样传递", async () => {
    const engine = new ExecEngine({ rootDir: root, shellRegistry: makeRegistry() });
    try {
      const result = await engine.run({ sessionId: "s1", command: "exit-code-7", profile: "cmd" });
      expect(result.exitCode).toBe(7);
      expect(result.ok).toBe(false);
    } finally {
      engine.dispose();
    }
  });

  it("powershell：UTF-8 stderr 正常解码", async () => {
    const engine = new ExecEngine({ rootDir: root, shellRegistry: makeRegistry() });
    try {
      const result = await engine.run({ sessionId: "s1", command: "stderr-msg", profile: "powershell" });
      expect(result.stderr).toContain("ERR-消息");
      expect(result.content).toContain("EXEC:stderr-msg");
    } finally {
      engine.dispose();
    }
  });

  it("windows 家族超时同样杀进程树", async () => {
    const engine = new ExecEngine({ rootDir: root, shellRegistry: makeRegistry() });
    try {
      const result = await engine.run({ sessionId: "s1", command: "hang", profile: "pwsh", timeoutMs: 1_000 });
      expect(result.timedOut).toBe(true);
      expect(result.ok).toBe(false);
      expect(engine.activeCount()).toBe(0);
    } finally {
      engine.dispose();
    }
  });

  it("fish profile 可执行（同引擎，仅 profile 不同）", async () => {
    const engine = new ExecEngine({ rootDir: root, shellRegistry: makeRegistry() });
    try {
      const result = await engine.run({ sessionId: "s1", command: "echo-fish", profile: "fish" });
      expect(result.ok).toBe(true);
      expect(result.content).toContain("EXEC:echo-fish");
    } finally {
      engine.dispose();
    }
  });
});

describe("TerminalManager 走 profile 层", () => {
  it("cmd：输入归一为 CRLF（0d 证据）+ 输出解码 + 退出码", async () => {
    const manager = new TerminalManager({
      rootDir: root,
      registry: makeRegistry(),
      flushIntervalMs: 5,
    });
    try {
      const chunks: string[] = [];
      const exits: Array<{ code: number | null }> = [];
      manager.onEvent((e) => {
        if (e.type === "data") chunks.push(e.data);
        if (e.type === "exit") exits.push({ code: e.code });
      });
      const info = await manager.start({ sessionId: "s1", profile: "cmd" });
      expect(info.state).toBe("ready");
      expect(info.profile).toBe("cmd");

      manager.input(info.terminalId, "hexprobe-carriage\n");
      await new Promise((resolve) => setTimeout(resolve, 300));
      expect(chunks.join("")).toContain("HEX:0d");

      manager.input(info.terminalId, "echo abc\n");
      await new Promise((resolve) => setTimeout(resolve, 200));
      expect(chunks.join("")).toContain("ECHO:echo abc");

      manager.input(info.terminalId, "exit 3\n");
      await new Promise((resolve) => setTimeout(resolve, 300));
      expect(exits.at(-1)?.code).toBe(3);
      expect(manager.list()[0].state).toBe("exited");
    } finally {
      manager.dispose();
    }
  });

  it("fish：LF 行尾（无 0d）", async () => {
    const manager = new TerminalManager({
      rootDir: root,
      registry: makeRegistry(),
      flushIntervalMs: 5,
    });
    try {
      const chunks: string[] = [];
      manager.onEvent((e) => {
        if (e.type === "data") chunks.push(e.data);
      });
      const info = await manager.start({ sessionId: "s1", profile: "fish" });
      manager.input(info.terminalId, "hexprobe-carriage\n");
      await new Promise((resolve) => setTimeout(resolve, 300));
      expect(chunks.join("")).toContain("HEX:0a");
    } finally {
      manager.dispose();
    }
  });
});
