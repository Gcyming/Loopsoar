/**
 * 本地限流器：把"上游允许的每分钟请求数"翻译成"本地排队"。
 *
 * 为什么要在本地做：很多免费/共享池模型只给个位数 RPM，而客户端对此一无所知，
 * 连发两三轮就 429，表现是"任务突然中断"。与其撞上去再重试（还会加剧限流），
 * 不如在发之前排队——用户看到的是慢一点，而不是失败。
 *
 * 算法：滑动窗口。窗口内已发满就等到最早那次请求滑出窗口为止。
 * 纯内存、无定时器、可中止（abort 时立刻抛错，不把停止按钮拖成几十秒）。
 */

export interface RateLimiter {
  /** 等到可以发下一个请求；signal 中止时立刻抛出。 */
  acquire: (signal?: AbortSignal) => Promise<void>;
  /** 当前的每分钟上限（0 = 不限）。 */
  limit: () => number;
}

/**
 * 按 rpm 建一个限流器。rpm <= 0 或非数字时返回"直通"实现。
 *
 * @param windowMs 窗口长度，默认 60s（与"每分钟"一致）；测试可传更小的值。
 */
export function createRateLimiter(rpm: number | null | undefined, windowMs = 60_000): RateLimiter {
  const limit = typeof rpm === "number" && Number.isFinite(rpm) && rpm > 0 ? Math.floor(rpm) : 0;
  /** 窗口内每次请求的时间戳（升序）。 */
  const stamps: number[] = [];

  return {
    limit: () => limit,
    acquire: async (signal?: AbortSignal) => {
      if (limit === 0) return;
      // 循环而不是"算一次延迟就睡"：醒来时可能已被别的并发请求挤占，需要再算一次。
      for (;;) {
        if (signal?.aborted) throw new DOMException("Aborted", "AbortError");
        const now = Date.now();
        // 丢掉滑出窗口的记录
        while (stamps.length > 0 && now - (stamps[0] as number) >= windowMs) stamps.shift();
        if (stamps.length < limit) {
          stamps.push(now);
          return;
        }
        const waitMs = windowMs - (now - (stamps[0] as number)) + 5;
        await new Promise<void>((resolve, reject) => {
          const timer = setTimeout(() => {
            signal?.removeEventListener("abort", onAbort);
            resolve();
          }, waitMs);
          const onAbort = (): void => {
            clearTimeout(timer);
            reject(new DOMException("Aborted", "AbortError"));
          };
          signal?.addEventListener("abort", onAbort, { once: true });
        });
      }
    },
  };
}
