/**
 * gateway 的准入：一次性配对码换长期令牌 + 失败锁定。
 *
 * 与 mobile-host 的 HostAuth 的差别：那边是**单**令牌（一台手机一个安装），
 * 这边是**多**设备 + 可吊销（借用 core 的 DeviceRegistry），因为被控的是一台桌面机器，
 * 你可能同时用手机、笔记本、公司的电脑连进来，也需要能单独吊销丢了的那一台。
 *
 * 失败锁定只统计**配对码**错误，不统计令牌错误。理由：
 *   · 配对码是 6 位、可猜（10^6），必须限次；
 *   · 令牌是 256 位随机串，猜不出来；而一个已被吊销的设备会拿着旧令牌一直重试，
 *     若把它算进失败次数，任何人都能靠「保留一个旧令牌不断请求」把主人锁在门外。
 * 这是对原项目「全局锁定」的一处有意收窄，代价与收益都写在 lockout.ts 里。
 */
import type { DeviceRegistry, LockoutController, PairedDevice } from "loopsoar-core/device";
import type { GatewayLockStatus, GatewayPairResponse } from "./protocol.js";

export interface GatewayAuthDeps {
  registry: DeviceRegistry;
  lockout: LockoutController;
}

export type PairOutcome =
  | { ok: true; response: GatewayPairResponse }
  | { ok: false; status: 423 | 400 | 401; body: { error: string; remaining?: number } };

export class GatewayAuth {
  private readonly registry: DeviceRegistry;
  private readonly lockout: LockoutController;

  constructor(deps: GatewayAuthDeps) {
    this.registry = deps.registry;
    this.lockout = deps.lockout;
  }

  lockStatus(): GatewayLockStatus {
    const s = this.lockout.status();
    return {
      locked: s.locked,
      failures: s.failures,
      maxFailures: s.maxFailures,
      remaining: s.remaining,
      lockedAt: s.lockedAt,
      lockedReason: s.lockedReason,
    };
  }

  isLocked(): boolean {
    return this.lockout.isLocked();
  }

  /** 本机是否开着配对窗口（**不返回码本码**）。 */
  pairingOpen(): boolean {
    return this.registry.currentPairingCode() !== null;
  }

  /** 用短码换令牌：成功时令牌只在这一刻出现，之后只能靠本机吊销重置。 */
  pair(rawCode: unknown, rawLabel: unknown, requester: string): PairOutcome {
    if (this.lockout.isLocked()) {
      const s = this.lockStatus();
      return { ok: false, status: 423, body: { error: "已锁定：请在被控机器上解除", remaining: s.remaining } };
    }
    const code = typeof rawCode === "string" ? rawCode.trim() : "";
    if (!/^\d{6}$/.test(code)) {
      // 形状不对也算一次失败：否则可以先探测码的形状再决定怎么猜。
      const s = this.lockout.recordFailure(requester);
      return { ok: false, status: 400, body: { error: "配对码为 6 位数字", remaining: s.remaining } };
    }
    const label = typeof rawLabel === "string" ? rawLabel : undefined;
    const out = this.registry.pair(code, label);
    if (!out.ok) {
      const s = this.lockout.recordFailure(requester);
      return { ok: false, status: 401, body: { error: out.message, remaining: s.remaining } };
    }
    this.lockout.recordSuccess();
    return { ok: true, response: { token: out.token, device: { id: out.device.id, label: out.device.label } } };
  }

  /** 校验令牌；命中未吊销设备即通过（并刷新 lastSeenAt）。 */
  verify(token: string | null | undefined): PairedDevice | null {
    return this.registry.verify(token);
  }
}
