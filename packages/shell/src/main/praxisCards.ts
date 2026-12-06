/**
 * praxis 卡片的"回合间传递"（壳层运行时）。
 *
 * ## 为什么需要它
 *
 * `chat.ts` 有个 `getSoulPraxis` 注入点，用来在**每一轮开始前**把「外生场景卡 + 假设」
 * 交给解释器跑一遍，把判定结果以指令形式注入提示词（`praxisDirective`）。
 * 但壳层从来没提供过它——那段代码写好了，一次也不会跑。
 *
 * 原因很实在：卡片来自 `praxis_check` 的一次调用（用户文件 / 网页表格），
 * 而调用发生在**工具执行期**，chat 的那段注入发生在**轮次开始前**。两者之间需要一个交接点。
 *
 * ## 为什么落盘，但带过期
 *
 * 只放内存的后果（用户实测）：重启之后她就忘了上次验过什么数据，
 * 同一批卡要重新跑一遍 `praxis_check` 才有——"外生判定"变成一次性效果。
 *
 * 但纯落盘也有问题：卡是「这份数据此刻长什么样」的快照。用户改了文件、页面变了，
 * 她还拿旧卡判分，那比不说更糟。所以落盘 + **写入时刻**，
 * 读的时候超过 TTL（默认 12 小时）就当没有——宁可沉默，不可用过期证据判分。
 *
 * 数据源（文件/页面）可以在卡上记 `source`，读的时候若源已经变了也作废：
 * 这一层只比"这张卡是什么时候写的"，不读用户文件（读文件是 `praxis_check` 的事）。
 */
import fs from "node:fs";
import path from "node:path";
import type { PraxisCard } from "loopsoar-core/soul";

/** 卡多久之后不再可信（毫秒）。12 小时：跨一个工作日还说得过去，隔夜就不该再用。 */
export const PRAXIS_CARD_TTL_MS = 12 * 60 * 60 * 1000;

interface PraxisSnapshot {
  cards: PraxisCard[];
  /** 卡从哪来（给用户看的一句说明，例如「用户文件 sales.csv」）。 */
  origin: string;
  /** 写入时刻（算 TTL 用）。 */
  at: number;
}

export interface PraxisCardsStore {
  /** praxis_check 跑完后登记本次的卡（下一轮起可用于注入）。 */
  record(cards: readonly PraxisCard[], origin: string): void;
  /** 供 chat 注入：没有卡（或已过期）时返回 undefined。 */
  read(): { cards: PraxisCard[]; origin: string } | undefined;
  /** 当前快照的写入时刻（诊断用；没有则 null）。 */
  recordedAt(): number | null;
}

/**
 * 创建卡片存储。
 *
 * @param file 落盘路径；不传则纯内存（测试用）。
 * @param now 时钟（测试可注入）。
 * @param ttlMs 过期时长。
 */
export function createPraxisCardsStore(opts: {
  file?: string;
  now?: () => number;
  ttlMs?: number;
} = {}): PraxisCardsStore {
  const now = opts.now ?? (() => Date.now());
  const ttl = opts.ttlMs ?? PRAXIS_CARD_TTL_MS;
  let cached: PraxisSnapshot | null = null;
  let loaded = false;

  const load = (): PraxisSnapshot | null => {
    if (loaded) return cached;
    loaded = true;
    if (!opts.file) return null;
    try {
      if (!fs.existsSync(opts.file)) return null;
      const raw = JSON.parse(fs.readFileSync(opts.file, "utf8")) as Partial<PraxisSnapshot>;
      if (!Array.isArray(raw.cards) || raw.cards.length === 0) return null;
      if (typeof raw.at !== "number") return null;
      // 过期即作废：宁可沉默，不可用过期证据判分。
      if (now() - raw.at > ttl) return null;
      cached = { cards: raw.cards, origin: typeof raw.origin === "string" ? raw.origin : "", at: raw.at };
      return cached;
    } catch {
      // 坏文件当没有：诊断旁路不能成为故障源。
      return null;
    }
  };

  const persist = (snapshot: PraxisSnapshot | null): void => {
    cached = snapshot;
    loaded = true;
    if (!opts.file) return;
    try {
      if (!snapshot) {
        if (fs.existsSync(opts.file)) fs.rmSync(opts.file, { force: true });
        return;
      }
      fs.mkdirSync(path.dirname(opts.file), { recursive: true });
      const tmp = `${opts.file}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(snapshot, null, 2), "utf8");
      fs.renameSync(tmp, opts.file);
    } catch {
      // 写失败只影响"下次重启还在不在"，不该打断本轮。
    }
  };

  return {
    record(cards, origin) {
      // 空卡等于"没有外生证据"：清掉旧的，避免继续用过期观测判分。
      if (cards.length === 0) {
        persist(null);
        return;
      }
      persist({ cards: [...cards], origin, at: now() });
    },
    read() {
      const snapshot = load();
      if (!snapshot) return undefined;
      return { cards: snapshot.cards, origin: snapshot.origin };
    },
    recordedAt() {
      const snapshot = load();
      return snapshot?.at ?? null;
    },
  };
}

/** 进程级默认实例（组合根用；测试请自建，别共享状态）。 */
let shared: PraxisCardsStore | null = null;

export function praxisCardsStore(dataDir?: string): PraxisCardsStore {
  if (!shared) {
    shared = createPraxisCardsStore(dataDir ? { file: path.join(dataDir, "praxis-cards.json") } : {});
  }
  return shared;
}

/** 供测试：重置进程级实例。 */
export function __resetPraxisCardsForTests(): void {
  shared = null;
}

/** 兼容旧调用点：登记到进程级实例。 */
export function recordPraxisCards(cards: readonly PraxisCard[], origin: string): void {
  praxisCardsStore().record(cards, origin);
}

/** 兼容旧调用点：读进程级实例。 */
export function readPraxisCards(): { cards: PraxisCard[]; origin: string } | undefined {
  return praxisCardsStore().read();
}
