/**
 * ShellProfile 注册表：本机真探测 9 个 shell（缺者给替代建议）+ 模板/引号/优先规则。
 * 覆盖矩阵：本机真测 bash/sh/dash；mock 协议测见 mobile-windowsProfile.mock.spec.ts。
 */
import path from "node:path";

import { describe, expect, it } from "vitest";

import {
  createShellProfileRegistry,
  PROFILE_KEYS,
  quoteCmdArgs,
  quotePosixArg,
  type ProbeResult,
} from "loopsoar-mobile-terminal";

const fixture = path.join(process.cwd(), "tests/mobile-terminal/fixtures/fake-shell.mjs");

describe("内置 profile 模板", () => {
  it("9 个 shell 全部在注册表清单中", () => {
    const registry = createShellProfileRegistry({ baseEnv: {} });
    expect(registry.list().map((p) => p.key)).toEqual([...PROFILE_KEYS]);
    expect(PROFILE_KEYS).toEqual(["bash", "zsh", "dash", "sh", "fish", "ksh", "pwsh", "cmd", "powershell"]);
  });

  it("bash / zsh / cmd / powershell / fish 的参数模板与平台属性", () => {
    const registry = createShellProfileRegistry({ baseEnv: {} });
    expect(registry.get("bash").execArgs("echo hi")).toEqual(["--noprofile", "--norc", "-c", "echo hi"]);
    expect(registry.get("bash").persistentArgs).toEqual(["--noprofile", "--norc", "-i"]);
    expect(registry.get("zsh").execArgs("pwd")).toEqual(["-f", "-c", "pwd"]);

    const cmd = registry.get("cmd");
    expect(cmd.execArgs('echo "a b"')).toEqual(["/d", "/s", "/c", '"echo \\"a b\\""']);
    expect(cmd.lineEnding).toBe("crlf");
    expect(cmd.encoding).toBe("gbk");
    expect(cmd.verbatim).toBe(true);

    expect(registry.get("powershell").encoding).toBe("utf-8");
    expect(registry.get("powershell").lineEnding).toBe("crlf");
    expect(registry.get("fish").initEnv).toEqual({ fish_greeting: "" });
  });

  it("引号规则：POSIX 单引号、cmd 整体双引号", () => {
    expect(quotePosixArg("a b'c")).toBe("'a b'\\''c'");
    expect(quoteCmdArgs('a"b')).toBe('"a\\"b"');
  });
});

describe("本机真实探测", () => {
  const registry = createShellProfileRegistry({ baseEnv: process.env });

  it("bash / sh / dash 在本机可用", async () => {
    for (const key of ["bash", "sh", "dash"] as const) {
      const result = await registry.detect(key);
      expect(result.available, key + " 应可用：" + (result.reason ?? "")).toBe(true);
    }
  });

  it("缺失 shell 标记 unavailable 并给替代建议", async () => {
    for (const key of ["zsh", "ksh", "fish", "cmd", "powershell", "pwsh"] as const) {
      const result = await registry.detect(key);
      expect(result.available, key + " 本机应缺失").toBe(false);
      expect(result.suggestion, key + " 应给替代建议").toBeTruthy();
      expect(result.reason).toBeTruthy();
    }
  });

  it("默认 shell 优先 SHELL 环境变量命中", async () => {
    const allOk = async (): Promise<ProbeResult> => ({ ok: true });
    const withBash = createShellProfileRegistry({ baseEnv: { SHELL: "/bin/bash" }, probe: allOk });
    expect((await withBash.defaultProfile())?.key).toBe("bash");

    const withZsh = createShellProfileRegistry({ baseEnv: { SHELL: "/usr/bin/zsh" }, probe: allOk });
    expect((await withZsh.defaultProfile())?.key).toBe("zsh");
  });

  it("SHELL 未命中时按 priority 取最小可用者", async () => {
    const allOk = async (): Promise<ProbeResult> => ({ ok: true });
    const registry2 = createShellProfileRegistry({ baseEnv: {}, probe: allOk });
    expect((await registry2.defaultProfile())?.key).toBe("bash");

    const onlyWindows = createShellProfileRegistry({
      baseEnv: {},
      probe: async (profile) => ({ ok: profile.key === "cmd" || profile.key === "powershell" }),
    });
    expect((await onlyWindows.defaultProfile())?.key).toBe("cmd");
  });

  it("全部不可用时返回 null（不静默回退硬编码 shell）", async () => {
    const registry3 = createShellProfileRegistry({ baseEnv: {}, probe: async () => ({ ok: false, reason: "missing" }) });
    expect(await registry3.defaultProfile()).toBeNull();
    expect(await registry3.available()).toEqual([]);
  });
});

describe("探测缓存与 overrides", () => {
  it("同一 cache TTL 内只探测一次，clearCache 后重新探测", async () => {
    let calls = 0;
    const registry = createShellProfileRegistry({
      baseEnv: {},
      probe: async () => {
        calls += 1;
        return { ok: true };
      },
      cacheTtlMs: 60_000,
    });
    await registry.detect("bash");
    await registry.detect("bash");
    expect(calls).toBe(1);
    registry.clearCache();
    await registry.detect("bash");
    expect(calls).toBe(2);
  });

  it("overrides 可替换 command/args（windows 家族 mock 的基础）", async () => {
    const registry = createShellProfileRegistry({
      baseEnv: process.env,
      overrides: {
        cmd: {
          command: process.execPath,
          probeArgs: [fixture, "--probe"],
          execArgs: (command) => [fixture, "--exec", "gbk", command],
        },
      },
    });
    const availability = await registry.detect("cmd");
    expect(availability.available).toBe(true);
    expect(availability.command).toBe(process.execPath);
  });
});
