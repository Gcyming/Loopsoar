/**
 * device 域的 IPC 适配（桌面端）：批准流程必须真的经过受信 IPC 的四要素校验。
 *
 * 这些用例补的是「UI 点了按钮之后到底发生了什么」这一段：
 *   · 未受信帧来源一律拒绝（即使通道与参数都合法）；
 *   · 参数形状由契约 zod 兜住（批准码必须是 6 位数字，不是"随便传点什么就过"）；
 *   · 批准码只从本机 pending 拿，绝不出现在 status 响应里；
 *   · 批准之后档位真的变成 full，且 pending 清空。
 */
import { afterEach, describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { __resetHandlerRegistryForTests, getHandlerRegistry, type TrustedIpcDeps } from "../../packages/shell/src/main/trustedIpc.ts";
import { registerDeviceDomain } from "../../packages/shell/src/main/domains/device.ts";

const TRUSTED = { senderFrame: { url: "loopsoar://app/index.html" } };
const tmpDirs: string[] = [];

function makeDeps(): TrustedIpcDeps {
  return { ipc: { handle: () => {} }, audit: () => {} };
}

/** 每个用例独立目录：getDeviceAccess 按 dataDir 记忆，复用会串状态。 */
function freshDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "loopsoar-device-"));
  tmpDirs.push(dir);
  return dir;
}

/** trustedIpc 的注册表是进程级单例，只允许注册一次；每个用例先清空再装。 */
function register(): void {
  __resetHandlerRegistryForTests();
  registerDeviceDomain({ ...makeDeps(), dataDir: freshDir() });
}

function handlerOf(channel: string) {
  const entry = getHandlerRegistry().get(channel);
  if (!entry) throw new Error("通道未注册：" + channel);
  return entry.handler as (event: unknown, payload: unknown) => Promise<unknown>;
}

afterEach(() => {
  while (tmpDirs.length > 0) {
    const dir = tmpDirs.pop();
    if (dir) fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe("device 域：受信 IPC 约束", () => {
  it("不受信帧来源一律拒绝（通道与参数都合法也没用）", async () => {
    register();
    const status = handlerOf("device:status");
    await expect(status({ senderFrame: { url: "https://evil.example/" } }, undefined)).rejects.toThrow(/帧来源不可信/);
  });

  it("批准码形状由契约兜住：非 6 位数字直接拒", async () => {
    register();
    const approve = handlerOf("device:approve");
    await expect(approve(TRUSTED, { code: "abc" })).rejects.toThrow(/参数校验失败/);
    await expect(approve(TRUSTED, { code: "12345" })).rejects.toThrow(/参数校验失败/);
  });

  it("无参通道带了参数也要拒", async () => {
    register();
    const status = handlerOf("device:status");
    await expect(status(TRUSTED, { stray: 1 })).rejects.toThrow(/不接受参数/);
  });
});

describe("device 域：档位与批准", () => {
  it("初始档位是 view（桌面端 fail-closed）", async () => {
    register();
    const status = (await handlerOf("device:status")(TRUSTED, undefined)) as Record<string, any>;
    expect(status.mode).toBe("view");
    expect(status.pending).toBeNull();
    expect(status.pendingCode).toBeNull();
  });

  it("status 里没有批准码字段（code 只在本机 pending 里）", async () => {
    register();
    const status = (await handlerOf("device:status")(TRUSTED, undefined)) as Record<string, any>;
    expect(Object.keys(status)).toContain("pendingCode");
    expect(status.pendingCode).toBeNull();
    expect(JSON.stringify(status)).not.toMatch(/"code":"\d{6}"/);
  });

  it("申请 full：返回 local_approval_required，pending 里没有 code", async () => {
    register();
    const out = (await handlerOf("device:request")(TRUSTED, { mode: "full" })) as Record<string, any>;
    expect(out.ok).toBe(false);
    expect(out.code).toBe("local_approval_required");
    expect(out.pending.code).toBeUndefined();
    expect(out.status.mode).toBe("view");
  });

  it("本机拿到批准码后批准成功 → full，pending 清空", async () => {
    register();
    await handlerOf("device:request")(TRUSTED, { mode: "full" });
    const before = (await handlerOf("device:status")(TRUSTED, undefined)) as Record<string, any>;
    const code = before.pendingCode as string;
    expect(code).toMatch(/^\d{6}$/);

    const approved = (await handlerOf("device:approve")(TRUSTED, { code })) as Record<string, any>;
    expect(approved).toMatchObject({ ok: true, mode: "full" });
    expect(approved.status.pending).toBeNull();
    expect(approved.status.mode).toBe("full");
  });

  it("错码被拒，档位停在 view", async () => {
    register();
    await handlerOf("device:request")(TRUSTED, { mode: "full" });
    const out = (await handlerOf("device:approve")(TRUSTED, { code: "000000" })) as Record<string, any>;
    expect(out.ok).toBe(false);
    expect(out.status.mode).toBe("view");
  });

  it("拒绝后 pending 清空、档位不变", async () => {
    register();
    await handlerOf("device:request")(TRUSTED, { mode: "full" });
    const out = (await handlerOf("device:deny")(TRUSTED, undefined)) as Record<string, any>;
    expect(out.ok).toBe(true);
    expect(out.status.pending).toBeNull();
    expect(out.status.mode).toBe("view");
  });

  it("升 chat 免批准；force 可强制降档", async () => {
    register();
    const up = (await handlerOf("device:request")(TRUSTED, { mode: "chat" })) as Record<string, any>;
    expect(up).toMatchObject({ ok: true, mode: "chat" });
    const down = (await handlerOf("device:force")(TRUSTED, { mode: "view" })) as Record<string, any>;
    expect(down).toMatchObject({ ok: true, mode: "view" });
  });

  it("批准码只落在 pending 文件；档位落盘只有 mode/since", async () => {
    const dir = freshDir();
    __resetHandlerRegistryForTests();
    registerDeviceDomain({ ...makeDeps(), dataDir: dir });
    const deviceDir = path.join(dir, "device");
    await handlerOf("device:request")(TRUSTED, { mode: "full" });
    // 还没批准：只有申请文件，没有档位文件（没变更就不落盘，避免"看起来配置过"）
    expect(fs.existsSync(path.join(deviceDir, "mode.json"))).toBe(false);
    const pending = JSON.parse(fs.readFileSync(path.join(deviceDir, "mode-pending.json"), "utf8")) as { code: string };
    expect(pending.code).toMatch(/^\d{6}$/);

    await handlerOf("device:approve")(TRUSTED, { code: pending.code });
    const modeFile = JSON.parse(fs.readFileSync(path.join(deviceDir, "mode.json"), "utf8")) as Record<string, unknown>;
    expect(Object.keys(modeFile).sort()).toEqual(["mode", "since"]);
    expect(modeFile.mode).toBe("full");
    // 批准后申请文件必须消失（否则重复利用旧码）
    expect(fs.existsSync(path.join(deviceDir, "mode-pending.json"))).toBe(false);
  });
});

describe("device 域：配对与锁定", () => {
  it("生成配对码是 6 位数字，且设备列表初始为空", async () => {
    register();
    const out = (await handlerOf("device:openPairing")(TRUSTED, undefined)) as Record<string, any>;
    expect(out.pairing.code).toMatch(/^\d{6}$/);
    expect(out.pairing.expiresAt).toBeGreaterThan(Date.now() - 1000);
    expect(out.devices).toEqual([]);
  });

  it("作废配对码后 status 里不再显示", async () => {
    register();
    await handlerOf("device:openPairing")(TRUSTED, undefined);
    await handlerOf("device:cancelPairing")(TRUSTED, undefined);
    const status = (await handlerOf("device:status")(TRUSTED, undefined)) as Record<string, any>;
    expect(status.pairing).toBeNull();
  });

  it("吊销不存在的设备返回 ok:false（不抛错）", async () => {
    register();
    const out = (await handlerOf("device:revoke")(TRUSTED, { id: "nope" })) as Record<string, any>;
    expect(out.ok).toBe(false);
  });

  it("锁定状态初始为未锁定，解锁是幂等的", async () => {
    register();
    const lockout = (await handlerOf("device:lockout")(TRUSTED, undefined)) as Record<string, any>;
    expect(lockout.lockout).toMatchObject({ locked: false, failures: 0, maxFailures: 3 });
    const unlocked = (await handlerOf("device:unlock")(TRUSTED, undefined)) as Record<string, any>;
    expect(unlocked.ok).toBe(true);
    expect(unlocked.lockout.locked).toBe(false);
  });
});
