/**
 * 安全只读工具的结果缓存（单次 run 内有效）。
 *
 * 为什么需要：模型在同一任务里经常重复调用同样的只读工具（例如反复 file_read 同一文件、
 * 反复 web_search 同一 query）。重复执行不仅慢，还会被防循环计数推向提前停止。
 * 只缓存「并发安全」即纯读工具的成功结果；任何非纯读工具执行前立刻清空缓存——
 * 写操作之后的旧读结果绝不复用（避免用过期文件内容误导模型）。
 */
import type { ToolResult } from "../tools/registry.js";
import { canonicalizeArgs } from "./policy.js";

export interface SafeReadCacheOptions {
  /** 最多缓存条目数（默认 32，LRU）。 */
  maxEntries?: number;
  /** 单条结果最大字符数，超过则不缓存（默认 256k）。 */
  maxEntryChars?: number;
}

export class SafeReadCache {
  private readonly entries = new Map<string, ToolResult>();
  private readonly maxEntries: number;
  private readonly maxEntryChars: number;

  constructor(opts: SafeReadCacheOptions = {}) {
    this.maxEntries = Math.max(1, Math.floor(opts.maxEntries ?? 32));
    this.maxEntryChars = Math.max(1, Math.floor(opts.maxEntryChars ?? 256_000));
  }

  private keyOf(name: string, args: unknown): string {
    try {
      return `${name}:${canonicalizeArgs(args)}`;
    } catch {
      return `${name}:<unserializable>`;
    }
  }

  lookup(name: string, args: unknown): ToolResult | undefined {
    const key = this.keyOf(name, args);
    const hit = this.entries.get(key);
    if (!hit) return undefined;
    // LRU：命中后移到末尾
    this.entries.delete(key);
    this.entries.set(key, hit);
    return hit;
  }

  /** 缓存成功且不易膨胀的只读结果；返回是否入缓存。 */
  store(name: string, args: unknown, result: ToolResult): boolean {
    if (!result.ok) return false;
    if (typeof result.content !== "string" || result.content.length > this.maxEntryChars) return false;
    if (result.images && result.images.length > 0) return false;
    const key = this.keyOf(name, args);
    this.entries.delete(key);
    this.entries.set(key, { ok: true, content: result.content, error: result.error });
    while (this.entries.size > this.maxEntries) {
      const oldest = this.entries.keys().next().value;
      if (oldest === undefined) break;
      this.entries.delete(oldest);
    }
    return true;
  }

  /** 任何可能产生副作用的调用执行前清空（写后读必须重新执行）。 */
  invalidate(): void {
    this.entries.clear();
  }

  size(): number {
    return this.entries.size;
  }
}
