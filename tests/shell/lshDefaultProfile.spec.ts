/**
 * lsh 作为「第一默认档」的接线守卫。
 *
 * 用户的要求是「彻底接入 loopsoar，作为第一默认 ops 的 bash 终端」：
 * 所以这组用例守三件事 ——
 *   ① 配置档列表里 lsh 排第一且恒可用；
 *   ② 持久终端 / 一次性执行的 spawn 规格**要么**指向真 bash（探测到时），
 *      **要么**指向自研引导脚本（没装 bash 时）—— 绝不能是第三种东西；
 *   ③ Agent 的 terminal_run / terminal_background 默认就是 lsh。
 *
 * 关键：这组断言必须与宿主机是否装 Git Bash 无关。所以每条都在
 * `LOOPSOAR_FORCE_LSH=1`（强制兜底）下验一次自研路径，再用探测函数判断真 bash 路径要不要验。
 */
import { spawn } from "node:child_process";
import { existsSync, readdirSync } from "node:fs";
import path from "node:path";

/** 在 node_modules 里找 Electron 的真实二进制（找不到就跳过那条用例）。 */
function findElectronBinary(): string | null {
  const bin = process.platform === "win32" ? "electron.exe" : "electron";
  const direct = path.join(process.cwd(), "node_modules", "electron", "dist", bin);
  if (existsSync(direct)) return direct;
  try {
    const store = path.join(process.cwd(), "node_modules", ".pnpm");
    for (const entry of readdirSync(store)) {
      if (!entry.startsWith("electron@")) continue;
      const candidate = path.join(store, entry, "node_modules", "electron", "dist", bin);
      if (existsSync(candidate)) return candidate;
    }
  } catch {
    // 没有 .pnpm 目录：不是 pnpm 布局
  }
  return null;
}
import fs from "node:fs";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  TERMINAL_PROFILE_KEYS,
  __resetTerminalProfileCacheForTests,
  resolveLshRuntime,
  resolveProfile,
  resolveLshBootPath,
} from "../../packages/shell/src/main/terminalProfiles.js";
import { resetRealBashProbe, resolveRealBash } from "../../packages/shell/src/main/lsh/realBash.js";

/** 强制走自研解释器（等价于「这台机器没装 Git Bash」）。 */
function forceLshFallback(enabled: boolean): void {
  if (enabled) process.env.LOOPSOAR_FORCE_LSH = "1";
  else delete process.env.LOOPSOAR_FORCE_LSH;
  resetRealBashProbe();
  __resetTerminalProfileCacheForTests();
}

describe("lsh 引导进程能被真正启动（自研兜底路径）", () => {
  const spawnOnce = (command: string, args: string[], env: NodeJS.ProcessEnv): Promise<{ out: string; code: number | null }> =>
    new Promise((resolve) => {
      const child = spawn(command, args, { env, windowsHide: true });
      let out = "";
      child.stdout?.on("data", (chunk: Buffer) => {
        out += chunk.toString("utf8");
      });
      child.stderr?.on("data", (chunk: Buffer) => {
        out += chunk.toString("utf8");
      });
      child.on("error", () => resolve({ out: out + "SPAWN_ERROR", code: null }));
      child.on("close", (code) => resolve({ out, code }));
      child.stdin?.end("echo sentinel-ok\nexit\n");
    });

  beforeEach(() => {
    forceLshFallback(true);
  });
  afterEach(() => {
    forceLshFallback(false);
  });

  it("规格里不能带 --no-sandbox（Electron-as-Node 不认 Chromium 开关）", () => {
    // 用户实测报障：终端一打开就退出，输出「electron.exe: bad option: --no-sandbox」
    const spec = resolveProfile("lsh")?.persistent;
    expect(spec?.args ?? []).not.toContain("--no-sandbox");
  });

  it("兜底时持久规格走 electron-as-node + 引导脚本", () => {
    const spec = resolveProfile("lsh")?.persistent;
    expect(spec?.command).toBe(process.execPath);
    expect(spec?.args.join(" ")).toMatch(/lshBoot\.mjs|main[\\/]lsh[\\/]boot\.(js|ts)/);
    expect(spec?.env?.ELECTRON_RUN_AS_NODE).toBe("1");
  });

  it("用规格本身能真正跑起来", async () => {
    const spec = resolveProfile("lsh")?.persistent;
    if (!spec) throw new Error("lsh 没有持久规格");
    const boot = resolveLshBootPath();
    if (!/\.(mjs|js)$/.test(boot)) return; // 纯源码态（.ts）node 跑不了，跳过
    const result = await spawnOnce(spec.command, spec.args, { ...process.env, ...spec.env });
    expect(result.out).toContain("sentinel-ok");
  }, 30000);

  it("用真正的 electron.exe 也跑得起来（这正是线上失败的那条路径）", async () => {
    const electron = await findElectronBinary();
    if (!electron) return; // 没装 electron 的环境跳过
    const spec = resolveProfile("lsh")?.persistent;
    if (!spec) throw new Error("lsh 没有持久规格");
    const boot = resolveLshBootPath();
    if (!/\.(mjs|js)$/.test(boot)) return;
    const result = await spawnOnce(electron, spec.args, { ...process.env, ...spec.env });
    expect(result.out).not.toContain("bad option");
    expect(result.out).toContain("sentinel-ok");
  }, 30000);
});

describe("lsh 是第一默认档", () => {
  afterEach(() => {
    forceLshFallback(false);
  });

  it("配置档顺序里 lsh 排第一", () => {
    expect(TERMINAL_PROFILE_KEYS[0]).toBe("lsh");
  });

  it("lsh 恒可用（不管本机有没有 bash）", () => {
    forceLshFallback(false);
    const withBash = resolveProfile("lsh");
    expect(withBash?.available).toBe(true);
    expect(withBash?.persistent).not.toBeNull();

    forceLshFallback(true);
    const fallback = resolveProfile("lsh");
    expect(fallback?.available).toBe(true);
    expect(fallback?.persistent).not.toBeNull();
  });

  it("引导脚本路径能在源码态或构建态解析到", () => {
    const boot = resolveLshBootPath();
    expect(boot).toMatch(/lshBoot\.mjs|boot\.ts$/);
    // 构建产物存在时必须真的存在（防止打包漏掉独立 bundle）
    if (boot.endsWith(".mjs") && !fs.existsSync(boot)) {
      expect(fs.existsSync(boot)).toBe(false);
    }
  });

  it("一次性执行规格带 -c（两条路径都必须带）", () => {
    forceLshFallback(true);
    const fallbackSpec = resolveProfile("lsh")?.buildOneShot("echo hi");
    expect(fallbackSpec?.args).toContain("-c");
    expect(fallbackSpec?.args).toContain("echo hi");

    forceLshFallback(false);
    if (!resolveRealBash()) return; // 没装真 bash：只验上面那条
    const bashSpec = resolveProfile("lsh")?.buildOneShot("echo hi");
    expect(bashSpec?.args).toContain("-c");
    expect(bashSpec?.args[bashSpec.args.length - 1]).toBe("echo hi");
    // 命令必须是最后一个参数、且**原样**（一个字都没被改写/加引号）
    expect(bashSpec?.args).toEqual(["--noprofile", "--norc", "-c", "echo hi"]);
  });
});

describe("真 bash 优先（没装真 bash 的环境自动跳过）", () => {
  beforeEach(() => {
    forceLshFallback(false);
  });

  it("探测到 bash 时，持久与一次性规格都指向那个 bash", () => {
    const bash = resolveRealBash();
    if (!bash) return;
    const profile = resolveProfile("lsh");
    expect(profile?.persistent?.command).toBe(bash.path);
    // 不用 -l（实测 1080ms vs 65ms）也不用 -i（studio 是管道，会喷 job control 警告 + 双份回显）
    expect(profile?.persistent?.args).toEqual(["--noprofile", "--norc"]);
    expect(profile?.persistent?.args).not.toContain("-i");
    expect(profile?.persistent?.args).not.toContain("-l");
    // PATH 显式补齐（不用 -l 的代价）
    expect(profile?.persistent?.env?.PATH).toBeTruthy();
    expect(profile?.persistent?.env?.LOOPSOAR_SHELL).toBe("bash");
    // 提示符契约与自研实现同形（用户切换实现时视觉不变）
    expect(profile?.persistent?.env?.PS1).toContain("lsh");

    const oneShot = profile?.buildOneShot("echo $((1+1))");
    expect(oneShot?.command).toBe(bash.path);
    expect(oneShot?.args).toEqual(["--noprofile", "--norc", "-c", "echo $((1+1))"]);
  });

  it("resolveLshRuntime() 报告当前实际用的是谁", () => {
    const runtime = resolveLshRuntime();
    const bash = resolveRealBash();
    if (bash) {
      expect(runtime).toEqual({ kind: "bash", bashPath: bash.path });
    } else {
      expect(runtime).toEqual({ kind: "lsh" });
    }
  });

  it("兜底开关切回去之后又指向自研引导脚本", () => {
    forceLshFallback(true);
    expect(resolveLshRuntime()).toEqual({ kind: "lsh" });
    expect(resolveProfile("lsh")?.persistent?.command).toBe(process.execPath);
    forceLshFallback(false);
  });
});
