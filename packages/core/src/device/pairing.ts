/**
 * 设备配对（桌面端视角）——纯逻辑，零 I/O。
 *
 * 为什么配对码 + 令牌两段式：
 *   · 配对码是**人**在两端之间搬运的一次性短码（6 位，5 分钟，单次有效）；
 *   · 令牌是**机器**长期保存的长随机串（256 位 base64url），配对成功后只回传一次。
 * 二者职责不同：短码可以手抄，所以必须短、必须一次性、必须有有效期；
 * 令牌要抵抗长期暴力猜测，所以必须长、必须持久化、必须能被单独吊销。
 *
 * 为什么落盘只存摘要：devices.json 里若躺着明文令牌，它就是一份可直接冒用的凭据。
 * 存 sha256 摘要后，文件泄露不构成冒用；校验用定长摘要 + 常时比较，
 * 不泄露长度或前缀信息（与 mobile-host 的 HostAuth 同一套做法，两端行为一致）。
 */
import { createHash, randomBytes, randomInt, timingSafeEqual } from "node:crypto";

export interface PairedDevice {
  id: string;
  /** 展示名（设备/用户自填，可为空 → 用 "设备 <短 id>"）。 */
  label: string;
  /** 令牌的 sha256 十六进制摘要；**明文令牌只在配对成功那一刻回传一次**。 */
  tokenDigest: string;
  pairedAt: number;
  lastSeenAt: number | null;
  /** 吊销时间；非空即已失效（保留记录以便审计，不物理删除）。 */
  revokedAt: number | null;
}

/** 对外的设备视图：不含摘要（列表接口用）。 */
export interface PublicDevice {
  id: string;
  label: string;
  pairedAt: number;
  lastSeenAt: number | null;
  revokedAt: number | null;
}

export interface DeviceRegistryStore {
  read(): unknown;
  save(devices: PairedDevice[]): void;
}

export interface OpenPairing {
  code: string;
  expiresAt: number;
}

export type PairOutcome =
  | { ok: true; device: PublicDevice; token: string }
  | { ok: false; code: "no_pairing" | "expired" | "bad_code" | "too_many_devices"; message: string };

export interface DeviceRegistryOptions {
  /** 配对码有效期（默认 5 分钟）。 */
  pairingTtlMs?: number;
  /** 最多同时有效设备数（默认 10）。 */
  maxDevices?: number;
  now?: () => number;
  genCode?: () => string;
  genId?: () => string;
  genToken?: () => string;
}

export function digestToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

/** 定长摘要的常时比较：避免 timingSafeEqual 的等长限制与长度泄露。 */
function sameToken(candidate: string, digest: string): boolean {
  const a = createHash("sha256").update(candidate).digest();
  const b = Buffer.from(digest, "hex");
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

function defaultCode(): string {
  return String(randomInt(100000, 1000000));
}

export class DeviceRegistry {
  private readonly store: DeviceRegistryStore;
  private readonly pairingTtlMs: number;
  private readonly maxDevices: number;
  private readonly now: () => number;
  private readonly genCode: () => string;
  private readonly genId: () => string;
  private readonly genToken: () => string;
  private devices: PairedDevice[];
  private pairing: OpenPairing | null = null;

  constructor(store: DeviceRegistryStore, options: DeviceRegistryOptions = {}) {
    this.store = store;
    this.pairingTtlMs = options.pairingTtlMs ?? 5 * 60 * 1000;
    this.maxDevices = options.maxDevices ?? 10;
    this.now = options.now ?? (() => Date.now());
    this.genCode = options.genCode ?? defaultCode;
    this.genId = options.genId ?? (() => randomBytes(6).toString("hex"));
    this.genToken = options.genToken ?? (() => randomBytes(32).toString("base64url"));
    this.devices = this.#load();
  }

  #load(): PairedDevice[] {
    const raw = this.store.read();
    if (!Array.isArray(raw)) return [];
    const rows: PairedDevice[] = [];
    for (const item of raw) {
      if (!item || typeof item !== "object") continue;
      const d = item as Partial<PairedDevice>;
      if (typeof d.id !== "string" || typeof d.tokenDigest !== "string") continue;
      rows.push({
        id: d.id,
        label: typeof d.label === "string" ? d.label : "",
        tokenDigest: d.tokenDigest,
        pairedAt: typeof d.pairedAt === "number" ? d.pairedAt : this.now(),
        lastSeenAt: typeof d.lastSeenAt === "number" ? d.lastSeenAt : null,
        revokedAt: typeof d.revokedAt === "number" ? d.revokedAt : null,
      });
    }
    return rows;
  }

  #save(): void {
    this.store.save(this.devices);
  }

  /** 本机发起配对：生成一次性短码（有效期 pairingTtlMs）。 */
  openPairing(): OpenPairing {
    const pairing: OpenPairing = { code: this.genCode(), expiresAt: this.now() + this.pairingTtlMs };
    this.pairing = pairing;
    return pairing;
  }

  /** 本机视角：当前待用配对码（设置页显示用）。过期即清空。 */
  currentPairingCode(): OpenPairing | null {
    if (!this.pairing) return null;
    if (this.pairing.expiresAt <= this.now()) {
      this.pairing = null;
      return null;
    }
    return this.pairing;
  }

  cancelPairing(): void {
    this.pairing = null;
  }

  /** 远程侧出示短码 + 自称名字 → 换长期令牌（只此一次返回明文）。 */
  pair(code: string, label?: string): PairOutcome {
    const open = this.currentPairingCode();
    if (!open) return { ok: false, code: "no_pairing", message: "本机没有待用的配对码，请在设备列表里生成" };
    if (code !== open.code) return { ok: false, code: "bad_code", message: "配对码不正确" };
    const active = this.devices.filter((d) => !d.revokedAt);
    if (active.length >= this.maxDevices) {
      return { ok: false, code: "too_many_devices", message: "已达设备上限（" + this.maxDevices + " 台），请先吊销一台" };
    }
    const token = this.genToken();
    const now = this.now();
    const device: PairedDevice = {
      id: this.genId(),
      label: (label ?? "").trim().slice(0, 60),
      tokenDigest: digestToken(token),
      pairedAt: now,
      lastSeenAt: null,
      revokedAt: null,
    };
    this.devices.push(device);
    this.pairing = null; // 单次有效
    this.#save();
    return { ok: true, device: this.#public(device), token };
  }

  /** 校验令牌：命中未吊销设备则记一次活跃时间。 */
  verify(token: string | null | undefined): PairedDevice | null {
    if (typeof token !== "string" || token.length === 0) return null;
    const digest = digestToken(token);
    for (const device of this.devices) {
      if (device.revokedAt) continue;
      if (!sameToken(token, device.tokenDigest)) continue;
      // digest 已算过：这里再比一次摘要而非令牌本体，语义与 mobile-host 一致（常时、定长）。
      if (digest.length !== device.tokenDigest.length) continue;
      device.lastSeenAt = this.now();
      this.#save();
      return device;
    }
    return null;
  }

  list(): PublicDevice[] {
    return this.devices.map((d) => this.#public(d));
  }

  /** 吊销：保留记录（审计需要「曾经配对过并被吊销」这一事实）。 */
  revoke(id: string): { ok: boolean; devices: PublicDevice[] } {
    const target = this.devices.find((d) => d.id === id);
    if (!target || target.revokedAt) return { ok: false, devices: this.list() };
    target.revokedAt = this.now();
    this.#save();
    return { ok: true, devices: this.list() };
  }

  #public(d: PairedDevice): PublicDevice {
    return {
      id: d.id,
      label: d.label || "设备 " + d.id.slice(0, 6),
      pairedAt: d.pairedAt,
      lastSeenAt: d.lastSeenAt,
      revokedAt: d.revokedAt,
    };
  }
}
