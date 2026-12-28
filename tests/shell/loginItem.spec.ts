/**
 * 开机自启（loginItem）：把偏好落到操作系统启动项。
 *
 * 这里守两件事：
 *   · 幂等——偏好没变就不要反复写注册表（轮询每 2 秒跑一次，写穿会把系统项搞乱）；
 *   · 失败不致命——注册表被策略锁死 / 开发态没有安装包时，应用必须还能起来。
 */
import { describe, expect, it } from "vitest";
import { applyLaunchAtLogin, type LoginItemApp } from "../../packages/shell/src/main/loginItem.ts";

function fakeApp(initial: boolean, over: { throwOnSet?: boolean } = {}) {
  const calls: { openAtLogin: boolean; openAsHidden?: boolean }[] = [];
  let current = initial;
  const app: LoginItemApp = {
    getLoginItemSettings: () => ({ openAtLogin: current }),
    setLoginItemSettings: (settings) => {
      if (over.throwOnSet) throw new Error("注册表被策略锁定");
      calls.push(settings);
      current = settings.openAtLogin;
    },
  };
  return { app, calls, state: () => current };
}

describe("applyLaunchAtLogin：幂等与生效", () => {
  it("开：写入启动项，并且开机时进托盘（openAsHidden）", () => {
    const { app, calls } = fakeApp(false);
    const result = applyLaunchAtLogin(app, true);
    expect(calls).toEqual([{ openAtLogin: true, openAsHidden: true }]);
    expect(result).toMatchObject({ ok: true, openAtLogin: true, changed: true });
  });

  it("已经开着再开一次：不重复写（轮询每 2 秒跑一次）", () => {
    const { app, calls } = fakeApp(true);
    const result = applyLaunchAtLogin(app, true);
    expect(calls).toEqual([]);
    expect(result).toMatchObject({ ok: true, changed: false });
  });

  it("关：把启动项撤掉", () => {
    const { app, calls, state } = fakeApp(true);
    const result = applyLaunchAtLogin(app, false);
    expect(calls).toEqual([{ openAtLogin: false, openAsHidden: false }]);
    expect(state()).toBe(false);
    expect(result).toMatchObject({ ok: true, changed: true });
  });

  it("注册项存在但 args 变了 → 视为未注册并重写（坏条目自愈）", () => {
    const calls: { openAtLogin: boolean; path?: string; args?: string[] }[] = [];
    let entry: { path?: string; args?: string[]; openAtLogin: boolean } | null = { path: "electron.exe", args: ["old-dir"], openAtLogin: true };
    const app: LoginItemApp = {
      // 模拟 Electron：只有 path+args 完全一致的条目才认为「开着」
      getLoginItemSettings: (options) =>
        options?.path && entry && entry.path === options.path && JSON.stringify(entry.args) === JSON.stringify(options.args ?? [])
          ? { openAtLogin: entry.openAtLogin }
          : options?.path
            ? { openAtLogin: false }
            : { openAtLogin: entry?.openAtLogin ?? false },
      setLoginItemSettings: (settings) => {
        calls.push(settings);
        entry = { path: settings.path, args: settings.args, openAtLogin: settings.openAtLogin };
      },
    };
    const result = applyLaunchAtLogin(app, true, { path: "electron.exe", args: ["--no-sandbox", "bundle.mjs"] });
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({ args: ["--no-sandbox", "bundle.mjs"] });
    expect(result).toMatchObject({ ok: true, changed: true });
  });

  it("开发态带上 path/args（否则开机拉起的是空 Electron）", () => {
    const { app, calls } = fakeApp(false);
    applyLaunchAtLogin(app, true, { path: "C:/dev/electron.exe", args: ["C:/repo/Parent file"] });
    expect(calls[0]).toMatchObject({ openAtLogin: true, path: "C:/dev/electron.exe", args: ["C:/repo/Parent file"] });
  });

  it("打包态不带 path/args（execPath 就是应用本身）", () => {
    const { app, calls } = fakeApp(false);
    applyLaunchAtLogin(app, true);
    expect(calls[0]).toEqual({ openAtLogin: true, openAsHidden: true });
  });

  it("系统拒绝时不抛错，只回 ok:false（自启不该让应用起不来）", () => {
    const { app } = fakeApp(false, { throwOnSet: true });
    const result = applyLaunchAtLogin(app, true);
    expect(result.ok).toBe(false);
    expect(result.error).toContain("注册表");
  });
});

/**
 * Electron 45 实测语义：
 *   · getLoginItemSettings(probe).openAtLogin 对带 args 的条目可能恒为 false（失真的布尔值）；
 *   · launchItems 只列「path 与探测/当前 execPath 一致」的条目（会把开关参数滤掉）；
 *   · setLoginItemSettings({ openAtLogin:false, name }) 能删掉同名旧值，不管它 path/args 是否一致。
 * 下面的假 app 按这套真实语义模拟 HKCU\...\Run（名字 → path/args/enabled）。
 */
function fakeElectron45(initial: { name: string; path: string; args: string[]; enabled?: boolean }[] = [], currentExec = "D:/loopsoar/Loopsoar.exe") {
  type Entry = { name: string; path: string; args: string[]; enabled: boolean };
  let entries: Entry[] = initial.map((e) => ({ enabled: true, ...e }));
  const calls: import("../../packages/shell/src/main/loginItem.ts").LoginItemSettings[] = [];
  const norm = (p: string) => p.replace(/\//g, "\\").toLowerCase();
  const stripSwitches = (args: string[]) => args.filter((a) => !a.startsWith("-"));
  const app: LoginItemApp = {
    getLoginItemSettings: (options) => {
      const probePath = norm(options?.path ?? currentExec);
      return {
        openAtLogin: false,
        launchItems: entries
          .filter((e) => norm(e.path) === probePath)
          .map((e) => ({ name: e.name, path: e.path, args: stripSwitches(e.args), enabled: e.enabled })),
      };
    },
    setLoginItemSettings: (settings) => {
      calls.push(settings);
      const name = settings.name ?? "com.loopsoar.app";
      entries = entries.filter((e) => e.name !== name);
      if (settings.openAtLogin) {
        entries.push({
          name,
          path: settings.path ?? currentExec,
          args: settings.args ?? [],
          enabled: settings.enabled !== false,
        });
      }
    },
  };
  return { app, calls, entries: () => entries };
}

describe("applyLaunchAtLogin：Electron 45 自启条目自愈", () => {
  const APP_NAME_ID = "com.loopsoar.app";
  const DEV_EXE = "D:/tool/electron.exe";
  const BUNDLE = "D:/tool/repo/main.bundle.mjs";
  const DEV_ARGS = ["--no-sandbox", BUNDLE];

  it("关自启：openAtLogin 失真的情况下仍按 name 删掉残留条目", () => {
    const { app, calls, entries } = fakeElectron45(
      [{ name: APP_NAME_ID, path: DEV_EXE, args: DEV_ARGS }],
      DEV_EXE,
    );
    const result = applyLaunchAtLogin(app, false, { name: APP_NAME_ID, path: DEV_EXE, args: DEV_ARGS });
    expect(calls).toEqual([{ openAtLogin: false, openAsHidden: false, name: APP_NAME_ID }]);
    expect(entries()).toEqual([]);
    expect(result).toMatchObject({ ok: true, openAtLogin: false, changed: true });
  });

  it("打包态看不到旧的 dev electron 残留（launchItems 按当前 execPath 过滤）时，关闭依然按 name 清理", () => {
    const { app, calls, entries } = fakeElectron45([{ name: APP_NAME_ID, path: DEV_EXE, args: DEV_ARGS }]);
    const result = applyLaunchAtLogin(app, false, { name: APP_NAME_ID });
    expect(calls).toEqual([{ openAtLogin: false, openAsHidden: false, name: APP_NAME_ID }]);
    expect(entries()).toEqual([]);
    expect(result).toMatchObject({ ok: true, openAtLogin: false, changed: false });
  });

  it("开启：同名旧条目指向旧 electron.exe 时重写为当前可执行文件", () => {
    const { app, calls, entries } = fakeElectron45([{ name: APP_NAME_ID, path: DEV_EXE, args: DEV_ARGS }]);
    const result = applyLaunchAtLogin(app, true, { name: APP_NAME_ID });
    expect(calls).toEqual([{ openAtLogin: true, openAsHidden: true, name: APP_NAME_ID, enabled: true }]);
    expect(entries()).toEqual([{ name: APP_NAME_ID, path: "D:/loopsoar/Loopsoar.exe", args: [], enabled: true }]);
    expect(result).toMatchObject({ ok: true, openAtLogin: true, changed: true });
  });

  it("开启幂等：条目 name/path/args 已一致（读回 args 被滤掉开关）时不重复写", () => {
    const { app, calls } = fakeElectron45([{ name: APP_NAME_ID, path: DEV_EXE, args: DEV_ARGS }], DEV_EXE);
    const result = applyLaunchAtLogin(app, true, { name: APP_NAME_ID, path: DEV_EXE, args: DEV_ARGS });
    expect(calls).toEqual([]);
    expect(result).toMatchObject({ ok: true, openAtLogin: true, changed: false });
  });

  it("开启：条目被系统禁用（enabled:false）时重写并重新启用", () => {
    const { app, calls, entries } = fakeElectron45([
      { name: APP_NAME_ID, path: "D:/loopsoar/Loopsoar.exe", args: [], enabled: false },
    ]);
    const result = applyLaunchAtLogin(app, true, { name: APP_NAME_ID });
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({ openAtLogin: true, name: APP_NAME_ID, enabled: true });
    expect(entries()[0].enabled).toBe(true);
    expect(result).toMatchObject({ ok: true, openAtLogin: true, changed: true });
  });

  it("开启：入口参数变了（旧 bundle 路径）→ 重写坏条目", () => {
    const { app, calls } = fakeElectron45(
      [{ name: APP_NAME_ID, path: DEV_EXE, args: ["--no-sandbox", "D:/tool/old-bundle.mjs"] }],
      DEV_EXE,
    );
    const result = applyLaunchAtLogin(app, true, { name: APP_NAME_ID, path: DEV_EXE, args: DEV_ARGS });
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({ openAtLogin: true, name: APP_NAME_ID, path: DEV_EXE, args: DEV_ARGS });
    expect(result).toMatchObject({ ok: true, openAtLogin: true, changed: true });
  });
});
