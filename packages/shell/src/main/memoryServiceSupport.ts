import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { MemoryFact } from "loopsoar-core/memory";
import type { LoopsoarPlatform } from "loopsoar-core/platform";

export const DEFAULT_EMBED_TIMEOUT_MS = 3_000;
export const TOKEN_CACHE_CAPACITY = 4_000;
/** sidecar（usage.json）版本：只放易变字段与使用事件，随时可删可重建。 */
export const SIDECAR_VERSION = 1;

/** 内容指纹：用于增量写，避免每次召回/捕获都重写全部 md。 */
export function hashText(text: string): string {
  return createHash("sha1").update(text).digest("hex");
}

/** 索引里存的 fact：剥掉易变字段，避免每次召回/记录使用都重写分片。 */
export function stableFact(fact: MemoryFact): MemoryFact {
  return { ...fact, accessCount: 0, lastAccessed: fact.timestamp, confidence: 0.6 };
}

/** 原子写临时文件路径；vault 内的事实/归档写到未监听的隐藏临时目录，避免自写事件拖慢整批落盘。 */
export function atomicTempPath(vaultPath: string, file: string, seq: number): string {
  const inside = (folder: string): boolean => file.startsWith(`${vaultPath}${path.sep}${folder}${path.sep}`);
  const dir = inside("facts") || inside("archive") ? path.join(vaultPath, ".loopsoar", "tmp") : path.dirname(file);
  fs.mkdirSync(dir, { recursive: true });
  return path.join(dir, `${path.basename(file)}.${process.pid}.${seq}.tmp`);
}

/** 从平台适配层解析 embed 能力；缺失/未实现时返回 null（不抛，交由 hash 降级）。 */
export function resolvePlatformEmbedder(
  platform: LoopsoarPlatform | undefined,
): ((texts: string[]) => Promise<number[][]>) | null {
  const adapter = platform?.embed as { embed?: unknown } | undefined;
  if (!adapter || typeof adapter.embed !== "function") return null;
  return (texts: string[]) =>
    (adapter.embed as (input: string[]) => Promise<number[][]>).call(adapter, texts);
}

/** 超时包装：本地模型不可用时必须在有限时间内失败并降级，不能挂住记忆加载。 */
export function withTimeout<T>(promise: Promise<T>, timeoutMs: number, label: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(
      () => reject(new Error(`${label} 超时（${timeoutMs}ms）`)),
      timeoutMs,
    );
    timer.unref?.();
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (err) => {
        clearTimeout(timer);
        reject(err);
      },
    );
  });
}

/** 把外部 embedding 返回值规整为 Float32Array（校验数量/维度/有限值；不合法返回 null → 降级）。 */
export function normalizeExternalVectors(
  raw: unknown,
  expectedCount: number,
): { dim: number; vectors: Float32Array[] } | null {
  if (!Array.isArray(raw) || raw.length !== expectedCount) return null;
  const vectors: Float32Array[] = [];
  let dim = 0;
  for (const item of raw) {
    if (!Array.isArray(item) || item.length === 0) return null;
    if (dim === 0) dim = item.length;
    else if (item.length !== dim) return null;
    const vector = new Float32Array(item.length);
    for (let i = 0; i < item.length; i++) {
      const value = Number(item[i]);
      if (!Number.isFinite(value)) return null;
      vector[i] = value;
    }
    vectors.push(vector);
  }
  return { dim, vectors };
}
