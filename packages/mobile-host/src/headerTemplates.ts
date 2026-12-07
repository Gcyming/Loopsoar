/**
 * 请求头模板与供应商内置默认头（与 PC 的 contracts/headerTemplate + shell/providerDefaults 同构）。
 *
 * 为什么移动端必须自带一份：
 *   · OpenCode Go 这类网关**没有** x-opencode-session 就直接 400，
 *     用户不可能自己知道要填 `{{sessionId}}` 这种写法；
 *   · 但把会话 ID 写死成一个固定值也不对——同一台设备上两个会话会互相顶掉。
 * 所以这里是"默认值 + 模板"，渲染时按当前会话替换。
 */

/** 可用的模板变量（设置页帮助文本与保存校验共用这份清单）。 */
export const HEADER_TEMPLATE_VARIABLES = ["sessionId", "provider", "model", "requestId", "timestamp"] as const;

export type HeaderTemplateVariable = (typeof HEADER_TEMPLATE_VARIABLES)[number];

export type HeaderTemplateVars = Partial<Record<HeaderTemplateVariable, string>>;

const PLACEHOLDER = /\{\{\s*([A-Za-z0-9_]+)\s*\}\}/g;

/** 已知必需头的供应商默认值：用户自定义头可以覆盖。 */
export function providerDefaultHeaders(provider: string, baseUrl: string): Record<string, string> {
  const defaults: Record<string, string> = {};
  // OpenCode 官方推理网关（Go 订阅 /inference/go 与按量 /inference 都算）
  if (/(^|\/\/)opencode\.ai\/inference\//i.test(baseUrl) || /^opencode-?(go|zen)$/i.test(provider.trim())) {
    defaults["User-Agent"] = "Loopsoar/1.0";
    defaults["x-opencode-session"] = "{{sessionId}}";
  }
  return defaults;
}

/** 渲染单个值：已知变量替换，未知变量原样保留（避免误删鉴权值）。 */
export function renderHeaderValue(value: string, vars: HeaderTemplateVars): string {
  return value.replace(PLACEHOLDER, (match, rawName: string) => {
    const name = rawName as HeaderTemplateVariable;
    if (!HEADER_TEMPLATE_VARIABLES.includes(name)) return match;
    return vars[name] ?? "";
  });
}

/** 渲染整组请求头。 */
export function renderHeaderTemplates(
  headers: Record<string, string> | undefined,
  vars: HeaderTemplateVars,
): Record<string, string> {
  if (!headers) return {};
  const output: Record<string, string> = {};
  for (const [key, value] of Object.entries(headers)) {
    output[key] = renderHeaderValue(value, vars);
  }
  return output;
}

/** 校验模板里是否有未知变量（保存前提示，避免用户以为生效了）。 */
export function unknownHeaderTemplateVariables(headers: Record<string, string> | undefined): string[] {
  if (!headers) return [];
  const unknown = new Set<string>();
  for (const value of Object.values(headers)) {
    for (const match of value.matchAll(PLACEHOLDER)) {
      if (!HEADER_TEMPLATE_VARIABLES.includes(match[1] as HeaderTemplateVariable)) unknown.add(match[1]);
    }
  }
  return [...unknown];
}
