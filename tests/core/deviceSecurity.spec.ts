/**
 * 失败锁定（core/device/lockout）与设备配对（core/device/pairing）。
 *
 * 这两块守的是「进不来」与「进来的是谁」：
 *   · 锁定必须是**全局**的——经隧道进来的请求源地址全是 127.0.0.1，按 IP 计数等于没做；
 *   · 锁定期间正确密码也进不来（否则锁定只是延迟，不是阻断）；
 *   · 配对码一次性、有有效期；令牌只在配对成功那一刻回传一次，落盘只存摘要；
 *   · 吊销立即生效，且保留记录（审计需要「曾经配对过并已吊销」这个事实）。
 */
import { describe, expect, it } from "vitest";
import {
  DEFAULT_FAILURE_WINDOW_MS,
  DEFAULT_MAX_FAILURES,
  LockoutController,
  type LockoutState,
  type LockoutStore,
} from "../../packages/core/src/device/lockout.ts";
import {
  DeviceRegistry,
  digestToken,
  type DeviceRegistryStore,
  type PairedDevice,
} from "../../packages/core/src/device/pairing.ts";

function lockStore(seed?: LockoutState) {
  const box: { state: LockoutState | null } = { state: seed ?? null };
  const store: LockoutStore = {
    read: () => (box.state ? JSON.parse(JSON.stringify(box.state)) : null),
    save: (s) => {
      box.state = JSON.parse(JSON.stringify(s));
    },
  };
  return { store, box };
}

describe("失败锁定：阈值与窗口", () => {
  it("默认 3 次 / 30 分钟", () => {
    expect(DEFAULT_MAX_FAILURES).toBe(3);
    expect(DEFAULT_FAILURE_WINDOW_MS).toBe(30 * 60 * 1000);
  });

  it("错 1 次不锁，remaining 递减", () => {
    const { store } = lockStore();
    const clock = { t: 1_000_000 };
    const lock = new LockoutController(store, { now: () => clock.t });
    const s = lock.recordFailure("127.0.0.1");
    expect(s.locked).toBe(false);
    expect(s.failures).toBe(1);
    expect(s.remaining).toBe(2);
  });

  it("错 3 次锁定", () => {
    const { store } = lockStore();
    const clock = { t: 1_000_000 };
    const lock = new LockoutController(store, { now: () => clock.t });
    for (let i = 0; i < 3; i += 1) lock.recordFailure("127.0.0.1");
    const s = lock.status();
    expect(s.locked).toBe(true);
    expect(s.lockedReason).toContain("3");
    expect(lock.isLocked()).toBe(true);
  });

  it("锁定期间正确凭据也进不来（isLocked 先于密码校验）", () => {
    const { store } = lockStore();
    const clock = { t: 1_000_000 };
    const lock = new LockoutController(store, { now: () => clock.t });
    for (let i = 0; i < 3; i += 1) lock.recordFailure("127.0.0.1");
    // 这里模拟「密码对了」：调用方必须先问 isLocked，锁定为真就不该继续
    expect(lock.isLocked()).toBe(true);
  });

  it("窗口外失败被剪枝（滑动窗口，不是固定周期重置）", () => {
    const { store } = lockStore();
    const clock = { t: 1_000_000 };
    const lock = new LockoutController(store, { now: () => clock.t });
    lock.recordFailure("a");
    lock.recordFailure("b");
    clock.t += 31 * 60 * 1000;
    const s = lock.recordFailure("c");
    expect(s.failures).toBe(1);
    expect(s.locked).toBe(false);
  });

  it("登录成功后计数清零（不继承旧的 N 次）", () => {
    const { store } = lockStore();
    const clock = { t: 1_000_000 };
    const lock = new LockoutController(store, { now: () => clock.t });
    lock.recordFailure("a");
    lock.recordFailure("b");
    lock.recordSuccess();
    expect(lock.status().failures).toBe(0);
    expect(lock.status().lastSuccessAt).toBe(clock.t);
  });

  it("本机解锁：清锁定 + 清计数，保留 lastSuccessAt", () => {
    const { store } = lockStore();
    const clock = { t: 1_000_000 };
    const lock = new LockoutController(store, { now: () => clock.t });
    lock.recordSuccess();
    for (let i = 0; i < 3; i += 1) lock.recordFailure("a");
    const s = lock.unlock();
    expect(s.locked).toBe(false);
    expect(s.failures).toBe(0);
    expect(s.lastSuccessAt).toBe(clock.t);
  });

  it("解锁后立刻再错 1 次不会马上锁（从 0 重新计数）", () => {
    const { store } = lockStore();
    const clock = { t: 1_000_000 };
    const lock = new LockoutController(store, { now: () => clock.t });
    for (let i = 0; i < 3; i += 1) lock.recordFailure("a");
    lock.unlock();
    const s = lock.recordFailure("a");
    expect(s.locked).toBe(false);
    expect(s.failures).toBe(1);
  });

  it("状态跨实例持久化（重启不忘掉锁定）", () => {
    const { store } = lockStore();
    const clock = { t: 1_000_000 };
    const lock = new LockoutController(store, { now: () => clock.t });
    for (let i = 0; i < 3; i += 1) lock.recordFailure("a");
    const again = new LockoutController(store, { now: () => clock.t });
    expect(again.isLocked()).toBe(true);
  });

  it("损坏的状态文件回落为未锁定 + 零计数", () => {
    const { store, box } = lockStore();
    box.state = { failures: "nope" } as unknown as LockoutState;
    const lock = new LockoutController(store);
    expect(lock.status()).toMatchObject({ locked: false, failures: 0 });
  });
});

function deviceStore(seed?: PairedDevice[]) {
  const box: { devices: PairedDevice[] | null } = { devices: seed ?? null };
  const store: DeviceRegistryStore = {
    read: () => (box.devices ? JSON.parse(JSON.stringify(box.devices)) : null),
    save: (d) => {
      box.devices = JSON.parse(JSON.stringify(d));
    },
  };
  return { store, box };
}

function registry(over: { codes?: string[]; tokens?: string[]; clock?: { t: number } } = {}) {
  const { store, box } = deviceStore();
  const codes = [...(over.codes ?? ["482913", "777777"])];
  const tokens = [...(over.tokens ?? ["tok-alpha", "tok-beta"])];
  const clock = over.clock ?? { t: 1_000_000 };
  let n = 0;
  const r = new DeviceRegistry(store, {
    now: () => clock.t,
    genCode: () => codes.shift() ?? "000000",
    genToken: () => tokens.shift() ?? "tok-fallback",
    genId: () => "dev" + String(++n),
  });
  return { r, store, box, clock };
}

describe("设备配对：短码换长期令牌", () => {
  it("配对码 6 位、有有效期", () => {
    const { r } = registry({ codes: ["482913"] });
    const open = r.openPairing();
    expect(open.code).toBe("482913");
    expect(open.expiresAt).toBeGreaterThan(0);
  });

  it("正确码换到令牌，且只回传一次", () => {
    const { r } = registry({ codes: ["482913"], tokens: ["tok-alpha"] });
    r.openPairing();
    const out = r.pair("482913", "我的手机");
    expect(out.ok).toBe(true);
    if (!out.ok) return;
    expect(out.token).toBe("tok-alpha");
    expect(out.device.label).toBe("我的手机");
    // 短码单次有效：再换一次必须失败
    expect(r.pair("482913", "再来一次")).toMatchObject({ ok: false, code: "no_pairing" });
  });

  it("没有开配对时配对被拒", () => {
    const { r } = registry();
    expect(r.pair("482913")).toMatchObject({ ok: false, code: "no_pairing" });
  });

  it("错码被拒，且配对码不被消费（可重试）", () => {
    const { r } = registry({ codes: ["482913"] });
    r.openPairing();
    expect(r.pair("000000")).toMatchObject({ ok: false, code: "bad_code" });
    expect(r.pair("482913").ok).toBe(true);
  });

  it("过期的配对码被拒", () => {
    const clock = { t: 1_000_000 };
    const { r } = registry({ codes: ["482913"], clock });
    r.openPairing();
    clock.t += 5 * 60 * 1000 + 1;
    expect(r.currentPairingCode()).toBeNull();
    expect(r.pair("482913")).toMatchObject({ ok: false, code: "no_pairing" });
  });

  it("落盘只存摘要，不存明文令牌", () => {
    const { r, box } = registry({ codes: ["482913"], tokens: ["tok-alpha"] });
    r.openPairing();
    r.pair("482913", "手机");
    const serialized = JSON.stringify(box.devices);
    expect(serialized).not.toContain("tok-alpha");
    expect(box.devices?.[0]?.tokenDigest).toBe(digestToken("tok-alpha"));
  });

  it("令牌校验：对的上才认，错的与空的一律 null", () => {
    const { r } = registry({ codes: ["482913"], tokens: ["tok-alpha"] });
    r.openPairing();
    r.pair("482913", "手机");
    expect(r.verify("tok-alpha")?.label).toBe("手机");
    expect(r.verify("tok-wrong")).toBeNull();
    expect(r.verify("")).toBeNull();
    expect(r.verify(null)).toBeNull();
  });

  it("校验成功会记 lastSeenAt", () => {
    const clock = { t: 1_000_000 };
    const { r } = registry({ codes: ["482913"], tokens: ["tok-alpha"], clock });
    r.openPairing();
    r.pair("482913");
    clock.t += 1234;
    r.verify("tok-alpha");
    expect(r.list()[0]?.lastSeenAt).toBe(clock.t);
  });

  it("吊销立即生效，令牌再也验不过", () => {
    const { r } = registry({ codes: ["482913"], tokens: ["tok-alpha"] });
    r.openPairing();
    const out = r.pair("482913");
    expect(out.ok).toBe(true);
    if (!out.ok) return;
    expect(r.revoke(out.device.id).ok).toBe(true);
    expect(r.verify("tok-alpha")).toBeNull();
  });

  it("吊销保留记录（审计要能看出曾经配对过）", () => {
    const { r } = registry({ codes: ["482913"], tokens: ["tok-alpha"] });
    r.openPairing();
    const out = r.pair("482913");
    if (!out.ok) return;
    r.revoke(out.device.id);
    const listed = r.list();
    expect(listed).toHaveLength(1);
    expect(listed[0]?.revokedAt).not.toBeNull();
  });

  it("重复吊销不报错也不改时间戳", () => {
    const clock = { t: 1_000_000 };
    const { r } = registry({ codes: ["482913"], tokens: ["tok-alpha"], clock });
    r.openPairing();
    const out = r.pair("482913");
    if (!out.ok) return;
    r.revoke(out.device.id);
    const at = r.list()[0]?.revokedAt;
    clock.t += 5000;
    expect(r.revoke(out.device.id).ok).toBe(false);
    expect(r.list()[0]?.revokedAt).toBe(at);
  });

  it("设备列表里没有令牌摘要（对外视图不带凭据材料）", () => {
    const { r } = registry({ codes: ["482913"], tokens: ["tok-alpha"] });
    r.openPairing();
    r.pair("482913", "手机");
    const row = r.list()[0] as Record<string, unknown>;
    expect(row.tokenDigest).toBeUndefined();
    expect(Object.keys(row).sort()).toEqual(["id", "label", "lastSeenAt", "pairedAt", "revokedAt"]);
  });

  it("空名字回落到「设备 <短 id>」", () => {
    const { r } = registry({ codes: ["482913"], tokens: ["tok-alpha"] });
    r.openPairing();
    const out = r.pair("482913", "   ");
    if (!out.ok) return;
    expect(out.device.label.startsWith("设备 ")).toBe(true);
  });

  it("设备数达上限后拒绝新配对", () => {
    const { store } = deviceStore(
      Array.from({ length: 10 }, (_, i) => ({
        id: "d" + i,
        label: "旧设备" + i,
        tokenDigest: digestToken("tok" + i),
        pairedAt: 1,
        lastSeenAt: null,
        revokedAt: null,
      })),
    );
    const r = new DeviceRegistry(store, { genCode: () => "482913", genToken: () => "tok-new", genId: () => "dnew" });
    r.openPairing();
    expect(r.pair("482913")).toMatchObject({ ok: false, code: "too_many_devices" });
  });

  it("吊销掉一台后腾出名额（上限按未吊销计）", () => {
    const { store } = deviceStore(
      Array.from({ length: 10 }, (_, i) => ({
        id: "d" + i,
        label: "旧设备" + i,
        tokenDigest: digestToken("tok" + i),
        pairedAt: 1,
        lastSeenAt: null,
        revokedAt: i === 0 ? 2 : null,
      })),
    );
    const r = new DeviceRegistry(store, { genCode: () => "482913", genToken: () => "tok-new", genId: () => "dnew" });
    r.openPairing();
    expect(r.pair("482913").ok).toBe(true);
  });
});
