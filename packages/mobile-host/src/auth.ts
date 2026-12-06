/**
 * 配对与令牌（fail-closed）。
 *
 * 手机上的服务默认监听局域网，凭据必须做到「不知道就是进不来」：
 *   · 首次启动生成 6 位配对码（打印在控制台，单次有效），POST /api/pair 用它换长时 token；
 *   · token 为 256 位随机 base64url，持久化在 <dataDir>/mobile-token.json（0600），
 *     重启复用——用户配对一次，之后所有请求都带它；
 *   · HTTP 走 Authorization: Bearer，WS 走 ?token= 查询参数，缺/错一律 401/断开；
 *   · 比较用 sha256 摘要 + timingSafeEqual（定长、常时），不泄露长度或前缀信息。
 */
import { createHash, randomBytes, randomInt, timingSafeEqual } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

export interface HostAuthInit {
  /** 显式注入 token（测试/自动化）；跳过持久化。 */
  token?: string;
  /** 显式注入配对码（测试）；缺省生成 6 位随机码。 */
  pairingCode?: string;
}

/** 定长摘要的常时比较（避免 timingSafeEqual 的等长限制与长度泄露）。 */
function sameSecret(a: string, b: string): boolean {
  const da = createHash("sha256").update(a).digest();
  const db = createHash("sha256").update(b).digest();
  return timingSafeEqual(da, db);
}

/** 读取或生成持久化 token（重启不换钥：用户配对一次即可）。 */
function loadOrCreateToken(dataDir: string): string {
  const file = path.join(dataDir, "mobile-token.json");
  try {
    const parsed = JSON.parse(fs.readFileSync(file, "utf8")) as { token?: unknown };
    if (typeof parsed.token === "string" && parsed.token.length >= 32) return parsed.token;
  } catch {
    // 不存在/损坏 → 重建
  }
  const token = randomBytes(32).toString("base64url");
  try {
    fs.mkdirSync(dataDir, { recursive: true });
    fs.writeFileSync(
      file,
      JSON.stringify({ token, createdAt: new Date().toISOString() }) + "\n",
      { mode: 0o600 },
    );
    try {
      fs.chmodSync(file, 0o600);
    } catch {
      // 平台不支持 chmod（proot 等）不视为失败：文件仍在应用数据目录内
    }
  } catch {
    // 持久化失败不阻断启动：本次进程内 token 仍有效，重启后重新配对即可
  }
  return token;
}

export class HostAuth {
  private readonly token: string;
  private pairingCode: string;
  private pairingUsed = false;

  constructor(dataDir: string, init: HostAuthInit = {}) {
    this.pairingCode = init.pairingCode ?? String(randomInt(100000, 1000000));
    this.token = init.token ?? loadOrCreateToken(dataDir);
  }

  /** 本次启动的配对码（CLI 打印给用户）。 */
  get code(): string {
    return this.pairingCode;
  }

  /** token 明文（仅本进程使用：启动回执/测试断言；绝不写日志、不随网络响应外发）。 */
  get tokenValue(): string {
    return this.token;
  }

  /** 配对码换 token：错码或已用过的码一律 null（单次失效）。 */
  pair(code: string): string | null {
    if (this.pairingUsed) return null;
    if (!sameSecret(code, this.pairingCode)) return null;
    this.pairingUsed = true;
    return this.token;
  }

  /** 校验请求携带的 token（Bearer 或 ?token=）。 */
  verify(candidate: string | null | undefined): boolean {
    if (typeof candidate !== "string" || candidate.length === 0) return false;
    return sameSecret(candidate, this.token);
  }
}
