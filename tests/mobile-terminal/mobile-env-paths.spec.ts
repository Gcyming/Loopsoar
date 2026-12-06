/**
 * env 白名单 + cwd 边界（纯函数层，无进程开销）：
 * 敏感变量剥除、PATH 兜底、越界三码、符号链接逃逸。
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  buildExecEnv,
  CwdError,
  DEFAULT_EXEC_PATH,
  isPathWithin,
  isSensitiveEnvName,
  resolveCwdWithin,
  resolveRootDir,
} from "loopsoar-mobile-terminal";

describe("buildExecEnv 环境变量治理", () => {
  it("白名单保留：POSIX 与 Windows 条目都生效，大小写不敏感", () => {
    const env = buildExecEnv({
      base: {
        PATH: "/base-bin",
        HOME: "/home/u",
        LANG: "C.UTF-8",
        TERM: "xterm-256color",
        TZ: "Asia/Shanghai",
        // Windows 风格键（宿主无关：白名单同时含两套）
        SystemRoot: "C:\\Windows",
        home: "/home/lower",
      },
    });
    expect(env.PATH).toBe("/base-bin");
    expect(env.HOME).toBe("/home/u");
    expect(env.LANG).toBe("C.UTF-8");
    expect(env.SystemRoot).toBe("C:\\Windows");
    // 小写键命中同一白名单条目，按原键名保留
    expect(env.home).toBe("/home/lower");
  });

  it("非白名单键一律剥除", () => {
    const env = buildExecEnv({ base: { NVM_DIR: "/nvm", COLOR: "red", PWD: "/somewhere" } });
    expect(env.NVM_DIR).toBeUndefined();
    expect(env.COLOR).toBeUndefined();
    expect(env.PWD).toBeUndefined();
  });

  it("敏感名剥除（base 与 extra 都过滤，大小写变体命中）", () => {
    const env = buildExecEnv({
      base: {
        API_KEY: "k",
        GITHUB_TOKEN: "t",
        password: "p",
        PRIVATE_KEY: "pk",
        DATABASE_CREDENTIALS: "c",
        SECRET_CODE: "s",
      },
      extra: { MY_TOKEN: "t2" },
    });
    expect(Object.keys(env)).not.toContain("API_KEY");
    expect(Object.keys(env)).not.toContain("GITHUB_TOKEN");
    expect(Object.keys(env)).not.toContain("password");
    expect(Object.keys(env)).not.toContain("PRIVATE_KEY");
    expect(Object.keys(env)).not.toContain("DATABASE_CREDENTIALS");
    expect(Object.keys(env)).not.toContain("SECRET_CODE");
    expect(Object.keys(env)).not.toContain("MY_TOKEN");
  });

  it("LOOPSOAR_ 前缀变量不外泄", () => {
    const env = buildExecEnv({
      base: { LOOPSOAR_SESSION: "s" },
      extra: { loopsoar_agent: "a" },
    });
    expect(Object.keys(env)).not.toContain("LOOPSOAR_SESSION");
    expect(Object.keys(env)).not.toContain("loopsoar_agent");
  });

  it("initEnv 保留任意非敏感名（profile 信任变量），敏感名剥除", () => {
    const env = buildExecEnv({
      initEnv: { PS1: "", HISTFILE: "/dev/null", PYTHONUNBUFFERED: "1", API_TOKEN: "x" },
    });
    expect(env.PS1).toBe("");
    expect(env.HISTFILE).toBe("/dev/null");
    expect(env.PYTHONUNBUFFERED).toBe("1");
    expect(Object.keys(env)).not.toContain("API_TOKEN");
  });

  it("覆盖序：base → initEnv → extra，后写覆盖；extra 可引入白名单外键", () => {
    const env = buildExecEnv({
      base: { PATH: "/base", TERM: "base-term" },
      initEnv: { PATH: "/init", TERM: "init-term" },
      extra: { PATH: "/extra", CUSTOM_FLAG: "1" },
    });
    expect(env.PATH).toBe("/extra");
    expect(env.TERM).toBe("init-term");
    expect(env.CUSTOM_FLAG).toBe("1");
  });

  it("PATH 缺失时补默认值；Windows 风格 Path 命中则不重复补", () => {
    expect(buildExecEnv({}).PATH).toBe(DEFAULT_EXEC_PATH);
    expect(buildExecEnv({ base: { HOME: "/h" } }).PATH).toBe(DEFAULT_EXEC_PATH);
    const winEnv = buildExecEnv({ base: { Path: "C:\\bin" } });
    expect(winEnv.Path).toBe("C:\\bin");
    expect(winEnv.PATH).toBeUndefined();
  });

  it("undefined 值跳过，不产生键", () => {
    const env = buildExecEnv({ base: { HOME: undefined } });
    expect(env.HOME).toBeUndefined();
    expect(Object.keys(env)).not.toContain("HOME");
  });
});

describe("isSensitiveEnvName", () => {
  it("命中各敏感族与空名", () => {
    for (const name of ["", "API_KEY", "APIKEY", "ACCESSKEY", "AUTH_TOKEN", "GITHUB_TOKEN", "MY_SECRET", "PASSWORD", "PASSWD", "privatekey", "CREDENTIAL"]) {
      expect(isSensitiveEnvName(name)).toBe(true);
    }
  });

  it("普通白名单名不误伤", () => {
    for (const name of ["PATH", "TERM", "SystemRoot", "KEYBOARD", "PUBLIC_VALUE", "HISTFILE"]) {
      expect(isSensitiveEnvName(name)).toBe(false);
    }
    // 连字符不命中：正则只认可选下划线；env 变量名本身不含连字符，非真实风险
    expect(isSensitiveEnvName("api-key")).toBe(false);
  });
});

describe("cwd 边界与解析", () => {
  let root: string;
  let outside: string;

  beforeEach(() => {
    root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "loopsoar-cwd-")));
    fs.mkdirSync(path.join(root, "sub"));
    fs.writeFileSync(path.join(root, "plain-file"), "x");
    outside = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "loopsoar-out-")));
  });

  afterEach(() => {
    fs.rmSync(root, { recursive: true, force: true });
    fs.rmSync(outside, { recursive: true, force: true });
  });

  it("root 本身与子目录都合法，返回 realpath", () => {
    expect(resolveCwdWithin(root)).toBe(root);
    expect(resolveCwdWithin(root, "sub")).toBe(fs.realpathSync(path.join(root, "sub")));
  });

  it("未传 requested 时使用 fallback；requested 优先于 fallback", () => {
    expect(resolveCwdWithin(root, undefined, path.join(root, "sub"))).toBe(
      fs.realpathSync(path.join(root, "sub")),
    );
    expect(resolveCwdWithin(root, ".", outside)).toBe(root);
  });

  it("不存在 → cwd_missing", () => {
    try {
      resolveCwdWithin(root, "nope");
      expect.unreachable("应当抛 CwdError");
    } catch (err) {
      expect(err).toBeInstanceOf(CwdError);
      expect((err as CwdError).code).toBe("cwd_missing");
      expect((err as Error).message).toContain("不存在");
    }
  });

  it("路径存在但不是目录 → cwd_not_directory", () => {
    try {
      resolveCwdWithin(root, "plain-file");
      expect.unreachable("应当抛 CwdError");
    } catch (err) {
      expect(err).toBeInstanceOf(CwdError);
      expect((err as CwdError).code).toBe("cwd_not_directory");
      expect((err as Error).message).toContain("不是目录");
    }
  });

  it("越界（相对 / 绝对 / 符号链接外指）→ cwd_escape", () => {
    for (const bad of ["../..", outside]) {
      try {
        resolveCwdWithin(root, bad);
        expect.unreachable("应当抛 CwdError");
      } catch (err) {
        expect((err as CwdError).code).toBe("cwd_escape");
        expect((err as Error).message).toContain("越界");
      }
    }
    // 沙箱内符号链接指向沙箱外：realpath 后逃逸，同样拒绝
    fs.symlinkSync(outside, path.join(root, "lnk-out"), "dir");
    try {
      resolveCwdWithin(root, "lnk-out");
      expect.unreachable("应当抛 CwdError");
    } catch (err) {
      expect((err as CwdError).code).toBe("cwd_escape");
    }
  });

  it("CwdError 形状：instanceof CwdError/Error，name 与 code 可读", () => {
    try {
      resolveCwdWithin(root, outside);
    } catch (err) {
      const e = err as CwdError;
      expect(e).toBeInstanceOf(Error);
      expect(e.name).toBe("CwdError");
      expect(e.code).toBe("cwd_escape");
    }
  });

  it("isPathWithin：root 含自身与子级，拒绝外部与 .. 逃逸", () => {
    expect(isPathWithin(root, root)).toBe(true);
    expect(isPathWithin(root, path.join(root, "sub"))).toBe(true);
    expect(isPathWithin(root, path.join(root, "sub", "..", "sub"))).toBe(true);
    expect(isPathWithin(root, path.join(root, ".."))).toBe(false);
    expect(isPathWithin(root, outside)).toBe(false);
  });

  it("resolveRootDir：返回 realpath，非目录报错", () => {
    expect(resolveRootDir(root)).toBe(root);
    try {
      resolveRootDir(path.join(root, "plain-file"));
      expect.unreachable("应当抛错");
    } catch (err) {
      expect((err as Error).message).toContain("rootDir 不是目录");
    }
  });
});
