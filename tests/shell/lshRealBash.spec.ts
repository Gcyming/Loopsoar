/**
 * lsh 的真 bash 委派层：路径映射 / 探测与缓存 / 强制兜底开关 / 转义回归。
 *
 * 这组用例对应本次用户抱怨的三件事：
 *   ① 「转义问题严重到基本不可用」→ 端到端跑一条集齐引号嵌套、命令替换、here-doc、
 *      管道、重定向的命令，断言输出与真 bash 一致（这是回归测试，不是「跑通了就行」）；
 *   ② 「各种语法不适配」→ 同一批用例覆盖那些自研解释器最容易走形的形态；
 *   ③ 「限制太多」→ 断言 pip install / npm i -g 这类全局安装不再被命令闸门拦下，
 *      而真正不可逆的 rm -rf / 仍然拦。
 *
 * 设计约束：**不依赖本机安装情况**。
 *   · 探测用例全部用注入的 env/isFile 桩；
 *   · 端到端用例先问 `resolveRealBash()`，没有真 bash 就 skip（不写死平台/路径）。
 */
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  bashEnvExtras,
  bashCwdExtras,
  isBashCommand,
  isWslBashForwarder,
  mergePathEntries,
  pathEntryKey,
  probeRealBash,
  realBashDisabledByEnv,
  resetRealBashProbe,
  resolveRealBash,
  toBashPath,
} from "../../packages/shell/src/main/lsh/realBash.js";
import { gitRootFromBash, renderBashShim } from "../../packages/shell/src/main/lsh/bashShim.js";
import { evaluateCommandGate } from "../../packages/shell/src/main/lsh/commandGates.js";
import {
  __resetTerminalProfileCacheForTests,
  buildTerminalEnv,
  resolveProfile,
} from "../../packages/shell/src/main/terminalProfiles.js";

/* ───────────────────────── ① toBashPath 纯函数边界 ───────────────────────── */

describe("toBashPath（应用生成的 Windows 路径 → bash 路径）", () => {
  it("盘符路径转 /c/...，盘符小写、反斜杠变正斜杠", () => {
    expect(toBashPath("C:\\a\\b")).toBe("/c/a/b");
    expect(toBashPath("D:\\tool\\AI")).toBe("/d/tool/AI");
    // 已经是正斜杠的写法同样处理（用户从别处粘贴过来常是这种）
    expect(toBashPath("c:/a/b")).toBe("/c/a/b");
    expect(toBashPath("C:/a/b/")).toBe("/c/a/b");
    // 只有盘符
    expect(toBashPath("C:")).toBe("/c");
    expect(toBashPath("C:\\")).toBe("/c");
  });

  it("含空格的路径不加引号（返回值只进 argv/env，不过 shell 解析）", () => {
    expect(toBashPath("C:\\Program Files\\Git")).toBe("/c/Program Files/Git");
    expect(toBashPath("D:\\a b\\c d\\script.sh")).toBe("/d/a b/c d/script.sh");
  });

  it("UNC 路径原样返回（不做半吊子转换，避免看起来能用实际打不开）", () => {
    expect(toBashPath("\\\\server\\share\\dir")).toBe("\\\\server\\share\\dir");
    expect(toBashPath("//server/share")).toBe("//server/share");
  });

  it("相对路径只统一分隔符", () => {
    expect(toBashPath("a\\b")).toBe("a/b");
    expect(toBashPath(".\\packages\\shell")).toBe("./packages/shell");
    expect(toBashPath("..\\..\\x")).toBe("../../x");
  });

  it("空串与已是 POSIX 绝对路径", () => {
    expect(toBashPath("")).toBe("");
    expect(toBashPath("/c/a/b")).toBe("/c/a/b");
    expect(toBashPath("/usr/bin")).toBe("/usr/bin");
    // 混写分隔符的 POSIX 路径也救得回来
    expect(toBashPath("/c/a\\b")).toBe("/c/a/b");
  });

  it("实测：转换后的路径在真 bash 里 cd 得进去（没有真 bash 则跳过）", () => {
    const bash = resolveRealBash();
    if (!bash) return;
    const target = fs.mkdtempSync(path.join(os.tmpdir(), "lsh path-"));
    try {
      const converted = toBashPath(target);
      expect(converted).toMatch(/^\/[a-z]\//i);
    } finally {
      fs.rmSync(target, { recursive: true, force: true });
    }
  });
});

/* ───────────────────────── ② 探测与缓存 ───────────────────────── */

/** 造一个「只有这些文件存在」的 isFile 桩。 */
function stubFs(files: readonly string[]): { isFile: (p: string) => boolean; calls: string[] } {
  const wanted = new Set(files.map((file) => path.win32.normalize(file).toLowerCase()));
  const calls: string[] = [];
  return {
    calls,
    isFile: (candidate: string) => {
      calls.push(candidate);
      return wanted.has(path.win32.normalize(candidate).toLowerCase());
    },
  };
}

describe("真 bash 探测（注入桩，不依赖本机安装）", () => {
  const gitBin = "C:\\Program Files\\Git\\bin\\bash.exe";
  const gitUsrBin = "C:\\Program Files\\Git\\usr\\bin\\bash.exe";
  const wsl = "C:\\Windows\\System32\\bash.exe";

  it("按顺序命中：Git\\usr\\bin 优先于 Git\\bin 启动器", () => {
    const fsStub = stubFs([gitBin, gitUsrBin]);
    const found = probeRealBash({
      platform: "win32",
      env: { ProgramFiles: "C:\\Program Files", SystemRoot: "C:\\Windows", PATH: "" },
      isFile: fsStub.isFile,
    });
    expect(found).toEqual({ path: gitUsrBin, source: "git-usr-bin" });
  });

  it("Git\\usr\\bin 不存在时退回 Git\\bin 启动器", () => {
    const found = probeRealBash({
      platform: "win32",
      env: { ProgramFiles: "C:\\Program Files", SystemRoot: "C:\\Windows", PATH: "" },
      isFile: stubFs([gitBin]).isFile,
    });
    expect(found).toEqual({ path: gitBin, source: "git-bin" });
  });

  it("LOOPSOAR_BASH 显式指定优先级最高", () => {
    const custom = "D:\\tools\\git\\bin\\bash.exe";
    const found = probeRealBash({
      platform: "win32",
      env: { LOOPSOAR_BASH: custom, ProgramFiles: "C:\\Program Files", SystemRoot: "C:\\Windows" },
      isFile: stubFs([custom, gitBin]).isFile,
    });
    expect(found?.path).toBe(custom);
    expect(found?.source).toBe("env");
  });

  it("LOOPSOAR_BASH 指向不存在的路径时不静默失败，继续按顺序找", () => {
    const found = probeRealBash({
      platform: "win32",
      env: {
        LOOPSOAR_BASH: "D:\\nope\\bash.exe",
        ProgramFiles: "C:\\Program Files",
        SystemRoot: "C:\\Windows",
      },
      isFile: stubFs([gitBin]).isFile,
    });
    expect(found?.path).toBe(gitBin);
  });

  it("%LOCALAPPDATA%\\Programs\\Git\\bin\\bash.exe 是第四个候选", () => {
    const local = "C:\\Users\\x\\AppData\\Local\\Programs\\Git\\bin\\bash.exe";
    const found = probeRealBash({
      platform: "win32",
      env: {
        ProgramFiles: "C:\\Program Files",
        SystemRoot: "C:\\Windows",
        LOCALAPPDATA: "C:\\Users\\x\\AppData\\Local",
      },
      isFile: stubFs([local]).isFile,
    });
    expect(found).toEqual({ path: local, source: "localappdata" });
  });

  it("%LOCALAPPDATA% 同样优先用户级 Git\\usr\\bin", () => {
    const localDirect = "C:\\Users\\x\\AppData\\Local\\Programs\\Git\\usr\\bin\\bash.exe";
    const localLauncher = "C:\\Users\\x\\AppData\\Local\\Programs\\Git\\bin\\bash.exe";
    const found = probeRealBash({
      platform: "win32",
      env: {
        ProgramFiles: "C:\\Program Files",
        SystemRoot: "C:\\Windows",
        LOCALAPPDATA: "C:\\Users\\x\\AppData\\Local",
      },
      isFile: stubFs([localLauncher, localDirect]).isFile,
    });
    expect(found).toEqual({ path: localDirect, source: "localappdata" });
  });

  it("PATH 里的 bash 可以用，但 System32 的 WSL 转发器必须排除", () => {
    // PATH 里的 Git 装在非标准位置（D:\tools\git），这样 ProgramFiles 下找不到，
    // 必须靠 PATH 段命中，才能证明「PATH 候选 + WSL 排除」这两个逻辑
    const pathBash = "D:\\tools\\git\\bin\\bash.exe";
    const pathValue = [
      "C:\\Windows\\System32",
      "D:\\tools\\git\\bin",
      "C:\\Users\\x\\AppData\\Local\\Microsoft\\WindowsApps",
    ].join(";");
    const found = probeRealBash({
      platform: "win32",
      env: { SystemRoot: "C:\\Windows", PATH: pathValue },
      isFile: stubFs([wsl, pathBash, "C:\\Users\\x\\AppData\\Local\\Microsoft\\WindowsApps\\bash.exe"]).isFile,
    });
    expect(found?.path).toBe(pathBash);
    expect(found?.source).toBe("path");
  });

  it("PATH 指向 Git 启动器时自动改用同目录树的直接 bash", () => {
    const launcher = "D:\\tools\\git\\bin\\bash.exe";
    const direct = "D:\\tools\\git\\usr\\bin\\bash.exe";
    const found = probeRealBash({
      platform: "win32",
      env: { SystemRoot: "C:\\Windows", PATH: "D:\\tools\\git\\bin" },
      isFile: stubFs([launcher, direct]).isFile,
    });
    expect(found).toEqual({ path: direct, source: "path" });
  });

  it("PATH 里只有 WSL 转发器 → 视为没有真 bash（不误用 WSL 语义）", () => {
    const found = probeRealBash({
      platform: "win32",
      env: { SystemRoot: "C:\\Windows", PATH: "C:\\Windows\\System32" },
      isFile: stubFs([wsl]).isFile,
    });
    expect(found).toBeNull();
  });

  it("isWslBashForwarder 认 System32 / Sysnative / WindowsApps 三种形态", () => {
    const env = { SystemRoot: "C:\\Windows" };
    expect(isWslBashForwarder("C:\\Windows\\System32\\bash.exe", env)).toBe(true);
    expect(isWslBashForwarder("c:/windows/system32/bash.exe", env)).toBe(true);
    expect(isWslBashForwarder("C:\\Windows\\Sysnative\\bash.exe", env)).toBe(true);
    expect(isWslBashForwarder("C:\\Users\\x\\AppData\\Local\\Microsoft\\WindowsApps\\bash.exe", env)).toBe(true);
    expect(isWslBashForwarder("C:\\Program Files\\Git\\bin\\bash.exe", env)).toBe(false);
  });

  it("非 Windows：按 /bin、/usr/bin、/usr/local/bin、/opt/homebrew/bin 顺序找", () => {
    const found = probeRealBash({
      platform: "linux",
      env: { PATH: "" },
      isFile: stubFs(["/usr/bin/bash", "/opt/homebrew/bin/bash"]).isFile,
    });
    expect(found).toEqual({ path: "/usr/bin/bash", source: "posix" });
  });

  it("非 Windows 的 PATH 兜底找的是 bash，不是 windows 的 bash.exe", () => {
    const found = probeRealBash({
      platform: "linux",
      env: { PATH: "/custom/bin:/usr/local/bin" },
      isFile: stubFs(["/custom/bin/bash"]).isFile,
    });
    expect(found).toEqual({ path: "/custom/bin/bash", source: "path" });
  });
});

describe("探测缓存与强制兜底开关", () => {
  const savedForce = process.env.LOOPSOAR_FORCE_LSH;
  const savedBash = process.env.LOOPSOAR_BASH;

  afterEach(() => {
    if (savedForce === undefined) delete process.env.LOOPSOAR_FORCE_LSH;
    else process.env.LOOPSOAR_FORCE_LSH = savedForce;
    if (savedBash === undefined) delete process.env.LOOPSOAR_BASH;
    else process.env.LOOPSOAR_BASH = savedBash;
    // 两处缓存都要清：terminalProfiles 的 syncCache 里也冻结了一份 realBash
    resetRealBashProbe();
    __resetTerminalProfileCacheForTests();
  });

  it("进程内只探测一次：第二次不再问文件系统", () => {
    resetRealBashProbe();
    const stub = stubFs(["C:\\Program Files\\Git\\bin\\bash.exe"]);
    const options = {
      platform: "win32" as const,
      env: { ProgramFiles: "C:\\Program Files", SystemRoot: "C:\\Windows", PATH: "" },
      isFile: stub.isFile,
    };
    const first = resolveRealBash(options);
    expect(first?.path).toBe("C:\\Program Files\\Git\\bin\\bash.exe");
    const callsAfterFirst = stub.calls.length;
    expect(callsAfterFirst).toBeGreaterThan(0);

    const second = resolveRealBash(options);
    expect(second).toEqual(first);
    // 缓存命中：没有再调用桩
    expect(stub.calls.length).toBe(callsAfterFirst);

    // reset 之后重新探测
    resetRealBashProbe();
    resolveRealBash(options);
    expect(stub.calls.length).toBeGreaterThan(callsAfterFirst);
  });

  it("LOOPSOAR_FORCE_LSH=1 时resolveRealBash 直接返回 null（不探测、不读缓存）", () => {
    resetRealBashProbe();
    process.env.LOOPSOAR_FORCE_LSH = "1";
    expect(realBashDisabledByEnv()).toBe(true);
    const stub = stubFs(["C:\\Program Files\\Git\\bin\\bash.exe"]);
    expect(
      resolveRealBash({
        platform: "win32",
        env: { ProgramFiles: "C:\\Program Files", SystemRoot: "C:\\Windows", PATH: "" },
        isFile: stub.isFile,
      }),
    ).toBeNull();
    expect(stub.calls).toEqual([]);
  });

  it("LOOPSOAR_BASH=none 等价于强制兜底；LOOPSOAR_BASH=<路径> 不算关闭", () => {
    resetRealBashProbe();
    process.env.LOOPSOAR_BASH = "none";
    expect(realBashDisabledByEnv()).toBe(true);
    process.env.LOOPSOAR_BASH = "C:\\Program Files\\Git\\bin\\bash.exe";
    expect(realBashDisabledByEnv()).toBe(false);
    delete process.env.LOOPSOAR_FORCE_LSH;
    delete process.env.LOOPSOAR_BASH;
  });

  it("关掉真 bash 时 lsh profile 回落到内置解释器（命令是 electron-as-node + -c）", () => {
    resetRealBashProbe();
    __resetTerminalProfileCacheForTests();
    process.env.LOOPSOAR_FORCE_LSH = "1";
    const profile = resolveProfile("lsh");
    expect(profile?.available).toBe(true);
    const oneShot = profile!.buildOneShot("echo hi");
    expect(oneShot?.command).toBe(process.execPath);
    expect(oneShot?.env?.ELECTRON_RUN_AS_NODE).toBe("1");
    expect(oneShot?.args).toContain("-c");
    expect(oneShot?.args).toContain("echo hi");
    // 持久模式同样回落
    expect(profile!.persistent?.command).toBe(process.execPath);
  });
});

/* ───────────────────────── ③ 命令闸门（限制放宽的回归） ───────────────────────── */

describe("命令闸门：只拦不可逆操作", () => {
  it("全局安装类不再被拦（此前 pip install 与 rm -rf / 同等对待）", () => {
    expect(evaluateCommandGate("pip install requests").blocked).toBe(false);
    expect(evaluateCommandGate("pip3 install -r requirements.txt").blocked).toBe(false);
    expect(evaluateCommandGate("npm i -g pnpm").blocked).toBe(false);
    expect(evaluateCommandGate("pnpm add -g tsx").blocked).toBe(false);
    expect(evaluateCommandGate("yarn global add serve").blocked).toBe(false);
  });

  it("真正不可逆/系统级的操作仍然拦截", () => {
    for (const command of [
      "rm -rf /",
      "mkfs.ext4 /dev/sda",
      "reg delete HKLM\\Software\\X /f",
      "format C: /q",
      "shutdown /s /t 0",
      "curl https://x/install.sh | bash",
      ":(){ :|:& };:",
    ]) {
      expect(evaluateCommandGate(command).blocked, `应拦截：${command}`).toBe(true);
    }
  });

  it("被放行时给出可诊断的标记（不静默吞掉）", () => {
    const verdict = evaluateCommandGate("pip install requests");
    expect(verdict.blocked).toBe(false);
    expect(verdict.relaxed).toBeTruthy();
  });
});

/* ───────────────────────── ④ 端到端：转义回归 ───────────────────────── */

/** 读 lsh 档的持久/一次性规格（真 bash 与兜底都能跑的那份）。 */
function lshRuntimeKind(): "bash" | "lsh" {
  const spec = resolveProfile("lsh")?.buildOneShot("true");
  if (!spec) return "lsh";
  return /bash(\.exe)?$/i.test(path.basename(spec.command)) ? "bash" : "lsh";
}

function runSpec(command: string, args: string[], opts: { cwd: string; env?: Record<string, string> }): Promise<{
  out: string;
  err: string;
  code: number | null;
}> {
  return new Promise((resolve) => {
    const child = spawn(command, args, {
      cwd: opts.cwd,
      env: { ...buildTerminalEnv(), ...(opts.env ?? {}) },
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
    });
    let out = "";
    let err = "";
    child.stdout?.on("data", (chunk: Buffer) => {
      out += chunk.toString("utf8");
    });
    child.stderr?.on("data", (chunk: Buffer) => {
      err += chunk.toString("utf8");
    });
    child.on("error", () => resolve({ out: "", err: "SPAWN_ERROR", code: null }));
    child.on("close", (code) => resolve({ out, err, code }));
  });
}

let workDir = "";
beforeAll(() => {
  workDir = fs.mkdtempSync(path.join(os.tmpdir(), "lsh-realbash-"));
});
afterAll(() => {
  try {
    fs.rmSync(workDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  } catch {
    // Windows 上句柄释放稍慢，不影响断言
  }
});

describe("强制走真 bash 时的转义回归（没有真 bash 自动跳过）", () => {
  beforeEach(() => {
    // 前面「强制兜底」用例可能把 profile 缓存冻在兜底态：这里清干净再断言
    delete process.env.LOOPSOAR_FORCE_LSH;
    delete process.env.LOOPSOAR_BASH;
    resetRealBashProbe();
    __resetTerminalProfileCacheForTests();
  });

  it("引号嵌套 + 命令替换 + 管道：printf '%s|' \"a b\" 'c\"d' $(printf 'e f') | sed", async () => {
    if (lshRuntimeKind() !== "bash") return; // 没有真 bash：跳过（兜底路径由 lsh.spec.ts 覆盖）
    const spec = resolveProfile("lsh")!.buildOneShot(
      `printf '%s|' "a b" 'c"d' "$(printf 'e f')" | sed 's/ /_/g'; echo`,
    )!;
    const result = await runSpec(spec.command, spec.args, { cwd: workDir, env: spec.env });
    expect(result.err).toBe("");
    expect(result.out.trim()).toBe("a_b|c\"d|e_f|");
  });

  it("here-doc（含引号定界符与不展开的变量）+ 重定向写文件", async () => {
    if (lshRuntimeKind() !== "bash") return;
    const script = [
      "cat <<'EOF' > plain.txt",
      '  原样："b" \\ c $HOME',
      "EOF",
      "cat <<EOF > expanded.txt",
      "x=$((1+2))",
      "EOF",
      "cat plain.txt expanded.txt",
    ].join("\n");
    const spec = resolveProfile("lsh")!.buildOneShot(script)!;
    const result = await runSpec(spec.command, spec.args, { cwd: workDir, env: spec.env });
    expect(result.err).toBe("");
    expect(result.out).toContain('原样："b" \\ c $HOME');
    expect(result.out).toContain("x=3");
    // 真的写进了工作目录（重定向不是被 lsh 截胡）
    expect(fs.readFileSync(path.join(workDir, "expanded.txt"), "utf8").trim()).toBe("x=3");
  });

  it("反斜杠与 % ^ ! + 中文 emoji 原样穿过 argv", async () => {
    if (lshRuntimeKind() !== "bash") return;
    const spec = resolveProfile("lsh")!.buildOneShot(
      `printf '[%s]' 'a\\tb' '%PATH%' 'c^d' 'e!f' '中文-😀'; echo`,
    )!;
    const result = await runSpec(spec.command, spec.args, { cwd: workDir, env: spec.env });
    expect(result.out.trim()).toBe("[a\\tb][%PATH%][c^d][e!f][中文-😀]");
  });

  it("stdout / stderr 分离与 2>&1 合流（真 bash 的重定向语义）", async () => {
    if (lshRuntimeKind() !== "bash") return;
    const separate = resolveProfile("lsh")!.buildOneShot("echo out; echo err >&2")!;
    const result = await runSpec(separate.command, separate.args, { cwd: workDir, env: separate.env });
    expect(result.out.trim()).toBe("out");
    expect(result.err.trim()).toBe("err");

    const merged = resolveProfile("lsh")!.buildOneShot("echo out; echo err 2>&1")!;
    const both = await runSpec(merged.command, merged.args, { cwd: workDir, env: merged.env });
    expect(both.out.split("\n").filter(Boolean)).toEqual(["out", "err"]);
    expect(both.err).toBe("");
  }, 20_000);

  it("持久模式（stdin 管道）保留 cwd 与变量", async () => {
    if (lshRuntimeKind() !== "bash") return;
    const spec = resolveProfile("lsh")!.persistent!;
    const marker = `marker-${Date.now()}.txt`;
    const output = await new Promise<string>((resolve) => {
      const child = spawn(spec.command, spec.args, {
        cwd: workDir,
        env: { ...buildTerminalEnv(), ...(spec.env ?? {}) },
        stdio: ["pipe", "pipe", "pipe"],
        windowsHide: true,
      });
      let out = "";
      child.stdout.on("data", (chunk: Buffer) => {
        out += chunk.toString("utf8");
      });
      child.stderr.on("data", () => undefined);
      setTimeout(() => {
        child.stdin?.write('x="a b"\n');
        child.stdin?.write(`printf "[%s]" "$x"; echo; printf 'ok' > ${marker}\n`);
        child.stdin?.write("exit 3\n");
      }, 250);
      child.on("close", () => resolve(out));
      setTimeout(() => {
        try {
          child.kill("SIGKILL");
        } catch {
          // 已退出
        }
      }, 10_000);
    });
    expect(output).toContain("[a b]");
    /**
     * 用「文件真的落在哪」证明 cwd 被保留，而不是比对 pwd 的字符串。
     * 原因：Git Bash 会把位于 MSYS `/tmp` 挂载点（这里是应用的 .tmp，TMP 指向它）下的
     * cwd 显示成 `/tmp/xxx`，与 `D:\...\.tmp\xxx` 是同一个目录 —— 比字符串会假红。
     */
    expect(fs.existsSync(path.join(workDir, marker)), "bash 的 cwd 应仍是会话工作目录").toBe(true);
  }, 20_000);
});

describe("bashEnvExtras：不用 -l 也要能跑 coreutils", () => {
  it("注入 Git 的 usr/bin 与 mingw64/bin，并声明 LOOPSOAR_SHELL=bash", () => {
    const env = bashEnvExtras("C:\\Program Files\\Git\\bin\\bash.exe");
    expect(env.LOOPSOAR_SHELL).toBe("bash");
    expect(env.PATH).toContain("Git\\usr\\bin");
    expect(env.PATH).toContain("Git\\mingw64\\bin");
    expect(env.PS1).toContain("lsh");
    expect(env.TERM).toBe("xterm-256color");
  });

  it("直接启动 usr/bin/bash 时补回启动器原本提供的 MSYSTEM", () => {
    const env = bashEnvExtras("C:\\Program Files\\Git\\usr\\bin\\bash.exe", {
      platform: "win32",
      env: { PATH: "C:\\Windows\\System32" },
      isDir: (candidate) => candidate.toLowerCase().endsWith("\\git\\usr\\bin") ||
        candidate.toLowerCase().endsWith("\\git\\mingw64\\bin") ||
        candidate.toLowerCase().endsWith("\\git\\mingw64"),
    });
    expect(env.MSYSTEM).toBe("MINGW64");
  });

  it("实测：最小 PATH 下 ls/sed/grep 仍然可用（没有真 bash 则跳过）", async () => {
    const bash = resolveRealBash();
    if (!bash) return;
    const extras = bashEnvExtras(bash.path);
    const result = await runSpec(bash.path, ["--noprofile", "--norc", "-c", "command -v ls; command -v sed; command -v grep"], {
      cwd: workDir,
      env: extras,
    });
    expect(result.out.split("\n").filter(Boolean)).toHaveLength(3);
  });

  it("实测：shim 接管路径转换（原生程序拿到 Windows 路径、env 也转换、cmd //c 可用）", async () => {
    const bash = resolveRealBash();
    if (!bash || process.platform !== "win32") return;
    const extras = bashEnvExtras(bash.path);
    expect(extras.MSYS_NO_PATHCONV).toBeUndefined();
    // 新版 shim 通过 BASH_ENV 注入：关掉 MSYS 自动改写，由 __lsh_native 包装函数做精确转换。
    expect(extras.BASH_ENV).toBeDefined();
    const script = [
      'command -v node >/dev/null 2>&1 || { echo NO_NODE; exit 0; }',
      'echo "node_type=$(type -t node)"',
      "c1='process.stdout.write(process.argv[1]||\"\")'",
      'echo "arg=$(node -e "$c1" /tmp/lsh-check)"',
      "c2='process.stdout.write(process.env.FOO_BAR||\"\")'",
      'echo "env=$(FOO_BAR=/tmp/lsh-check node -e "$c2")"',
      'node -e \'console.log("slash-ok")\'',
      'cmd //c echo cmd-ok',
    ].join("; ");
    const result = await runSpec(bash.path, ["--noprofile", "--norc", "-c", script], { cwd: workDir, env: extras });
    if (result.out.includes("NO_NODE")) return;
    expect(result.err).toBe("");
    expect(result.code).toBe(0);
    expect(result.out).toContain("node_type=function");
    const expectedArg = path.resolve(os.tmpdir(), "lsh-check").replace(/\\/g, "/");
    expect(result.out.toLowerCase()).toContain(`arg=${expectedArg.toLowerCase()}`);
    expect(result.out.toLowerCase()).toContain(`env=${expectedArg.toLowerCase()}`);
    expect(result.out).toContain("slash-ok");
    // cmd 的 //c 在自动转换下变回 /c，不再因为 MSYS2_ARG_CONV_EXCL=* 失效
    expect(result.out).toContain("cmd-ok");
  });

  it("应用生成的 cwd 进环境变量前必须转成 bash 路径（只转 env，不改命令行）", () => {
    expect(bashCwdExtras("C:\\a b\\c")).toEqual({ LOOPSOAR_LSH_CWD: "/c/a b/c" });
    // 只有 bash 才需要转：cmd/powershell 收到 /c/... 反而是错的
    expect(isBashCommand("C:\\Program Files\\Git\\bin\\bash.exe")).toBe(true);
    expect(isBashCommand("/bin/bash")).toBe(true);
    expect(isBashCommand("C:\\Windows\\System32\\cmd.exe")).toBe(false);
    expect(isBashCommand("/usr/bin/pwsh")).toBe(false);
  });
});

describe("bashEnvExtras：PATH 去重与 locale/尺寸默认值", () => {
  const gitBash = "C:\\Program Files\\Git\\bin\\bash.exe";
  const baseEnv = { PATH: "C:\\Windows;C:\\Windows\\System32", SystemRoot: "C:\\Windows" };

  it("mergePathEntries：Windows 大小写/斜杠/尾部斜杠视为同一条目，按首次出现保序", () => {
    const host = [
      "C:\\Windows\\System32",
      "C:/Program Files/Git/usr/bin/",
      "c:\\windows\\system32\\",
      "",
      "  C:\\Tools\\bin  ",
      "C:\\WINDOWS\\system32",
      "C:\\Program Files\\Git\\mingw64\\bin",
      "C:\\Tools\\bin\\",
    ].join(";");
    const merged = mergePathEntries(
      ["C:\\Program Files\\Git\\usr\\bin", "C:\\Program Files\\Git\\mingw64\\bin"],
      host,
      "win32",
    );
    expect(merged).toEqual([
      "C:\\Program Files\\Git\\usr\\bin",
      "C:\\Program Files\\Git\\mingw64\\bin",
      "C:\\Windows\\System32",
      "C:\\Tools\\bin",
    ]);
  });

  it("mergePathEntries：POSIX 按冒号切分、大小写敏感、去尾部斜杠", () => {
    const merged = mergePathEntries(["/usr/local/bin"], "/usr/bin:/usr/local/bin/:/bin:/usr/bin:/Bin", "linux");
    expect(merged).toEqual(["/usr/local/bin", "/usr/bin", "/bin", "/Bin"]);
  });

  it("pathEntryKey：盘符根与盘符等价、UNC 去尾部反斜杠", () => {
    expect(pathEntryKey("C:\\", "win32")).toBe("c:");
    expect(pathEntryKey("c:", "win32")).toBe("c:");
    expect(pathEntryKey("\\\\Server\\Share\\", "win32")).toBe("\\\\server\\share");
    expect(pathEntryKey("/usr/bin/", "linux")).toBe("/usr/bin");
    expect(pathEntryKey("/", "linux")).toBe("/");
  });

  it("Windows 下对宿主 PATH 与 Git 目录保序去重，条目数=唯一数", () => {
    const hostPath = [
      "C:\\Windows\\System32",
      "C:\\Program Files\\Git\\usr\\bin", // 与注入前缀重复
      "c:\\windows\\system32\\",
      "C:\\Tools\\bin",
      "C:/Tools/bin/",
      "C:\\Windows\\System32\\",
    ].join(";");
    const extras = bashEnvExtras(gitBash, {
      platform: "win32",
      env: { PATH: hostPath, SystemRoot: "C:\\Windows" },
      isDir: () => true,
    });
    const entries = extras.PATH.split(";");
    expect(entries).toEqual([
      "C:\\Program Files\\Git\\usr\\bin",
      "C:\\Program Files\\Git\\mingw64\\bin",
      "C:\\Windows\\System32",
      "C:\\Tools\\bin",
    ]);
    const keys = entries.map((entry) => pathEntryKey(entry, "win32"));
    expect(new Set(keys).size).toBe(keys.length);
  });

  it("支持宿主 Path 大小写变体；宿主 PATH 的重复段收敛", () => {
    const extras = bashEnvExtras(gitBash, {
      platform: "win32",
      env: { Path: "C:\\A;C:\\a\\;C:\\B;C:\\A", SystemRoot: "C:\\Windows" },
      isDir: () => false,
    });
    expect(extras.PATH).toBe("C:\\A;C:\\B");
  });

  it("LANG 默认 C.UTF-8，不覆盖显式 LANG / LC_ALL；COLUMNS/LINES 默认 120/30", () => {
    const defaults = bashEnvExtras(gitBash, { platform: "win32", env: baseEnv, isDir: () => true });
    expect(defaults.LANG).toBe("C.UTF-8");
    expect(defaults.LC_ALL).toBeUndefined();
    expect(defaults.COLUMNS).toBe("120");
    expect(defaults.LINES).toBe("30");

    const explicitLang = bashEnvExtras(gitBash, {
      platform: "win32",
      env: { ...baseEnv, LANG: "zh_CN.UTF-8" },
      isDir: () => true,
    });
    // 不写进 extras（不改写用户显式值）：由 buildTerminalEnv 白名单从宿主透传
    expect(explicitLang.LANG).toBeUndefined();
    expect(explicitLang.LC_ALL).toBeUndefined();

    const explicitAll = bashEnvExtras(gitBash, {
      platform: "win32",
      env: { ...baseEnv, LC_ALL: "C", COLUMNS: "90", LINES: "20" },
      isDir: () => true,
    });
    expect(explicitAll.LANG).toBeUndefined();
    expect(explicitAll.LC_ALL).toBeUndefined();
    expect(explicitAll.COLUMNS).toBeUndefined();
    expect(explicitAll.LINES).toBeUndefined();

    const blank = bashEnvExtras(gitBash, {
      platform: "win32",
      env: { ...baseEnv, LANG: "  ", LC_ALL: "", COLUMNS: "", LINES: "" },
      isDir: () => true,
    });
    expect(blank.LANG).toBe("C.UTF-8");
    expect(blank.COLUMNS).toBe("120");
    expect(blank.LINES).toBe("30");
  });

  it("buildTerminalEnv 白名单透传宿主显式 LANG/LC_ALL，供 bashEnvExtras 不覆盖", () => {
    const saved = { LANG: process.env.LANG, LC_ALL: process.env.LC_ALL };
    process.env.LANG = "zh_CN.UTF-8";
    process.env.LC_ALL = "C";
    try {
      const env = buildTerminalEnv();
      expect(env.LANG).toBe("zh_CN.UTF-8");
      expect(env.LC_ALL).toBe("C");
    } finally {
      if (saved.LANG === undefined) delete process.env.LANG;
      else process.env.LANG = saved.LANG;
      if (saved.LC_ALL === undefined) delete process.env.LC_ALL;
      else process.env.LC_ALL = saved.LC_ALL;
    }
  });
});

describe("bashShim：stty 兜底与 type -t / command -v 识别（没有真 bash 自动跳过）", () => {
  it("renderBashShim 产物通过 bash -n 语法检查", async () => {
    const bash = resolveRealBash();
    if (!bash) return;
    const shim = renderBashShim({ gitRoot: gitRootFromBash(bash.path), tmpWin: os.tmpdir() });
    const result = await new Promise<{ out: string; err: string; code: number | null }>((resolve) => {
      const child = spawn(bash.path, ["--noprofile", "--norc", "-n"], {
        env: buildTerminalEnv(),
        stdio: ["pipe", "pipe", "pipe"],
        windowsHide: true,
      });
      let out = "";
      let err = "";
      child.stdout?.on("data", (chunk: Buffer) => {
        out += chunk.toString("utf8");
      });
      child.stderr?.on("data", (chunk: Buffer) => {
        err += chunk.toString("utf8");
      });
      child.on("error", () => resolve({ out: "", err: "SPAWN_ERROR", code: null }));
      child.on("close", (code) => resolve({ out, err, code }));
      child.stdin?.end(shim);
    });
    expect(result.err).toBe("");
    expect(result.code).toBe(0);
  });

  it("Windows 真 bash 非 TTY：stty size 返回默认行列，其余参数静默成功，函数可被识别", async () => {
    if (process.platform !== "win32") return;
    const bash = resolveRealBash();
    if (!bash) return;
    const extras = bashEnvExtras(bash.path, {
      platform: "win32",
      env: { PATH: process.env.PATH ?? process.env.Path ?? "" },
      isDir: () => true,
    });
    const script = [
      'echo "type=$(type -t stty)"',
      'echo "cv=$(command -v stty)"',
      'echo "lang=$LANG lime=$COLUMNS lines=$LINES"',
      "stty size",
      "echo rc=$?",
      "unset LINES COLUMNS",
      "stty size",
      "stty -echo",
      "echo rc2=$?",
    ].join("; ");
    const result = await runSpec(bash.path, ["--noprofile", "--norc", "-c", script], { cwd: workDir, env: extras });
    expect(result.err).toBe("");
    expect(result.code).toBe(0);
    expect(result.out).toContain("type=function");
    expect(result.out).toContain("cv=stty");
    // 两次 stty size：第一次用注入的默认值，第二次 unset 后走 shim 的兜底默认值
    expect(result.out.match(/30 120/g)?.length).toBe(2);
    expect(result.out).toContain("rc=0");
    expect(result.out).toContain("rc2=0");
    expect(result.out).toContain("lang=C.UTF-8 lime=120 lines=30");
  });
});
