/**
 * 站点授权（壳层持久化层）：<dataDir>/browser-grants.json
 *
 * 与 core/browser/grants.ts 的分工：
 *   · core —— 归一化、覆盖语义、过期/撤销、序列化（纯函数，可单测）；
 *   · 这里 —— 落盘、损坏恢复、与策略源对接（把账本喂给 decideBrowserAction）。
 *
 * 设计要点（每条都有代价，写清为什么）：
 *   - 原子写（tmp + rename）：授权是"用户点过的证据"，写一半坏掉就变成"全部重新授权"，代价高。
 *   - 损坏时改名保留现场（.corrupt-<ts>）并空库启动：不阻断启动，也不静默覆盖原始证据。
 *   - 读失败 fail-closed 到"空账本"：浏览器控制仍可用，只是每个站点都要重新授权。
 *   - 写失败不抛：授权是旁路能力，磁盘异常不该让 IPC 调用抛错或崩主进程；但调用方拿得到 ok:false。
 */
import fs from "node:fs";
import path from "node:path";
import {
  EMPTY_LEDGER,
  findGrant,
  parseGrants,
  pruneGrants,
  revokeGrant,
  serializeGrants,
  upsertGrant,
  type GrantEntry,
  type GrantLedger,
  type GrantSource,
} from "loopsoar-core/browser";

export interface BrowserGrantsStoreOptions {
  dataDir: string;
  now?: () => number;
  /** 文件名覆盖（测试用）。 */
  fileName?: string;
}

export interface GrantListView {
  entries: GrantEntry[];
  /** 落盘文件里被跳过的条目（UI 应提示"授权记录有损坏"）。 */
  corrupt: Array<{ index: number; reason: string }>;
}

export interface BrowserGrantsStore {
  /** 读账本（每次从内存缓存返回；首次访问从磁盘加载）。 */
  ledger(): GrantLedger;
  list(): GrantListView;
  /** 写入/覆盖一条授权（actions 为空 = 撤销）。 */
  grant(input: { origin: string; actions: readonly string[]; grantedBy?: GrantSource; ttlMs?: number; note?: string }): {
    ok: boolean;
    entry?: GrantEntry;
    error?: string;
  };
  revoke(origin: string): { ok: boolean; removed: boolean };
  /** 交给策略源用：已剔除过期条目。 */
  policyGrants(): GrantEntry[];
  /** 查询（过期视为无）。 */
  find(originOrUrl: string): GrantEntry | null;
  /** 供测试/诊断：当前 corrupt 数量。 */
  corruptCount(): number;
}

export function createBrowserGrantsStore(opts: BrowserGrantsStoreOptions): BrowserGrantsStore {
  const now = opts.now ?? (() => Date.now());
  const file = path.join(opts.dataDir, opts.fileName ?? "browser-grants.json");
  let cached: GrantLedger | null = null;
  let corrupt: Array<{ index: number; reason: string }> = [];

  const load = (): GrantLedger => {
    if (cached) return cached;
    let text: string | null = null;
    try {
      text = fs.existsSync(file) ? fs.readFileSync(file, "utf8") : null;
    } catch {
      // 读不到（权限/IO）：按"没有授权"处理，不阻断浏览器功能。
      cached = { version: 1, entries: [] };
      return cached;
    }
    const parsed = parseGrants(text);
    corrupt = parsed.corrupt;
    if (parsed.corrupt.some((item) => item.index === -1)) {
      // 整份文件不可解析：保留现场再空库启动（用户可人工抢救，后续写入不会覆盖证据）。
      try {
        fs.renameSync(file, `${file}.corrupt-${now()}`);
      } catch {
        // 改名失败也继续：宁可没有备份，也不能让启动失败。
      }
    }
    const pruned = pruneGrants(parsed.ledger, now()).ledger;
    cached = pruned;
    return cached;
  };

  const persist = (next: GrantLedger): { ok: boolean; error?: string } => {
    cached = next;
    try {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      const tmp = `${file}.tmp`;
      fs.writeFileSync(tmp, serializeGrants(next), "utf8");
      fs.renameSync(tmp, file);
      return { ok: true };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  };

  return {
    ledger: () => load(),
    list() {
      const ledger = load();
      return { entries: ledger.entries, corrupt };
    },
    grant(input) {
      const current = load();
      const origin = String(input.origin ?? "").trim();
      if (!origin) return { ok: false, error: "缺少 origin" };
      const next = upsertGrant(current, {
        origin,
        actions: input.actions ?? [],
        grantedBy: input.grantedBy ?? "user",
        now: now(),
        ...(typeof input.ttlMs === "number" ? { ttlMs: input.ttlMs } : {}),
        ...(input.note ? { note: input.note } : {}),
      });
      if (next === current) {
        // upsert 原样返回 = origin 不可授权（file://、带凭据、非法 URL）。
        return { ok: false, error: `无法授权的地址：${origin}（只支持 http/https，且不能带凭据）` };
      }
      const written = persist(next);
      if (!written.ok) return { ok: false, error: `授权已生效但写入失败：${written.error ?? ""}` };
      const entry = next.entries.find((item) => item.origin === (findGrant(next, origin, now())?.origin ?? "")) ?? undefined;
      return entry ? { ok: true, entry } : { ok: true };
    },
    revoke(origin) {
      const current = load();
      const next = revokeGrant(current, origin);
      if (next.entries.length === current.entries.length) return { ok: true, removed: false };
      const written = persist(next);
      return { ok: written.ok, removed: true };
    },
    policyGrants() {
      return pruneGrants(load(), now()).ledger.entries;
    },
    find(originOrUrl) {
      return findGrant(load(), originOrUrl, now());
    },
    corruptCount: () => corrupt.length,
  };
}
