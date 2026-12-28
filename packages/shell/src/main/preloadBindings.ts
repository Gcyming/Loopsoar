/** 把契约通道表转换成 preload 的附加参数；组合根只注入表，不再复制映射逻辑。 */
export function buildPreloadBindings(
  bindings: Record<string, { domain: string; method: string }>,
): { channel: string; domain: string; method: string }[] {
  return Object.entries(bindings).map(([channel, binding]) => ({
    channel,
    domain: binding.domain,
    method: binding.method,
  }));
}
