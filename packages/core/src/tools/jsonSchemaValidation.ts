/**
 * 工具参数 JSON Schema 校验与有限类型修复。
 *
 * 为什么需要：模型经常把数字写成 `"5"`、把对象参数序列化成字符串、或顺手多塞一个
 * 未声明字段。直接在工具执行器里用 `as` 强转会把坏数据带进业务层；直接全拒又会让
 * 小错误变成一轮失败。因此这里做「有边界的修复 + 拒绝其余」：
 *   - 只修复标量类型（数字/布尔/字符串互转）与 JSON 字符串解析（对象/数组）；
 *   - 不做猜测性语义转换（不把 "yes" 当 true、不把单个值包成数组）；
 *   - 额外字段默认拒绝（stripUnknown: true 时才剥离并记录 repair）；
 *   - 所有修复/错误都带 `$.path`，可直接回给模型或写日志。
 *
 * 支持生成的 JsonSchema 子集：type / properties / required / additionalProperties /
 * items / enum / anyOf / 字符串与数值边界 / pattern / 常见 format。
 */
import type { JsonSchema } from "./jsonSchema.js";

export interface ToolArgumentValidationOptions {
  /** 是否允许标量/JSON 字符串类型修复（默认 true）。 */
  coerce?: boolean;
  /** 遇到 additionalProperties=false 的未知字段：true 剥离并记录，false（默认）报错。 */
  stripUnknown?: boolean;
  /** 最多记录的 error 数（默认 8，防止大对象刷屏）。 */
  maxErrors?: number;
}

export interface ToolArgumentValidationResult {
  ok: boolean;
  /** 修复后的参数值（ok=false 时也返回已解析的尽力结果，便于诊断/日志）。 */
  value: unknown;
  errors: string[];
  repairs: string[];
}

interface ValidationContext {
  coerce: boolean;
  stripUnknown: boolean;
  maxErrors: number;
  errors: string[];
  repairs: string[];
  truncated: boolean;
}

const MAX_DEPTH = 32;

function addError(ctx: ValidationContext, path: string, message: string): void {
  if (ctx.errors.length >= ctx.maxErrors) {
    if (!ctx.truncated) {
      ctx.truncated = true;
      ctx.errors.push("…（错误过多，已截断）");
    }
    return;
  }
  ctx.errors.push(`${path}: ${message}`);
}

function addRepair(ctx: ValidationContext, path: string, message: string): void {
  ctx.repairs.push(`${path}: ${message}`);
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function isSchemaObject(schema: unknown): schema is JsonSchema & Record<string, unknown> {
  return isPlainObject(schema);
}

function typeOfValue(value: unknown): string {
  if (value === null) return "null";
  if (Array.isArray(value)) return "array";
  return typeof value;
}

function cloneValue<T>(value: T): T {
  try {
    return structuredClone(value);
  } catch {
    return value;
  }
}

function deepEqual(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (typeof a !== typeof b || a === null || b === null) return false;
  if (Array.isArray(a) && Array.isArray(b)) {
    return a.length === b.length && a.every((item, i) => deepEqual(item, b[i]));
  }
  if (isPlainObject(a) && isPlainObject(b)) {
    const ka = Object.keys(a);
    const kb = Object.keys(b);
    return ka.length === kb.length && ka.every((k) => Object.prototype.hasOwnProperty.call(b, k) && deepEqual(a[k], b[k]));
  }
  return false;
}

function coerceScalar(schemaType: string, value: unknown, path: string, ctx: ValidationContext): { ok: boolean; value: unknown } {
  if (schemaType === "string") {
    if (typeof value === "string") return { ok: true, value };
    // 只把有限数字转字符串（常见 id/code）；布尔不转字符串，避免 false→"false" 这类猜测。
    if (ctx.coerce && typeof value === "number" && Number.isFinite(value)) {
      addRepair(ctx, path, `数字 ${value} 已转为字符串`);
      return { ok: true, value: String(value) };
    }
    return { ok: false, value };
  }
  if (schemaType === "number" || schemaType === "integer") {
    if (typeof value === "number") return { ok: true, value };
    if (ctx.coerce && typeof value === "string" && value.trim() !== "") {
      const parsed = Number(value);
      if (Number.isFinite(parsed)) {
        addRepair(ctx, path, `字符串 "${value}" 已转为数字 ${parsed}`);
        return { ok: true, value: parsed };
      }
    }
    return { ok: false, value };
  }
  if (schemaType === "boolean") {
    if (typeof value === "boolean") return { ok: true, value };
    if (ctx.coerce && typeof value === "string") {
      const lower = value.trim().toLowerCase();
      if (lower === "true" || lower === "false") {
        const parsed = lower === "true";
        addRepair(ctx, path, `字符串 "${value}" 已转为布尔 ${parsed}`);
        return { ok: true, value: parsed };
      }
    }
    return { ok: false, value };
  }
  if (schemaType === "null") {
    return { ok: value === null, value };
  }
  if (schemaType === "object") {
    if (isPlainObject(value)) return { ok: true, value };
    if (ctx.coerce && typeof value === "string" && value.trim() !== "") {
      try {
        const parsed = JSON.parse(value);
        if (isPlainObject(parsed)) {
          addRepair(ctx, path, "JSON 字符串已解析为对象");
          return { ok: true, value: parsed };
        }
      } catch {
        // fallthrough
      }
    }
    return { ok: false, value };
  }
  if (schemaType === "array") {
    if (Array.isArray(value)) return { ok: true, value };
    if (ctx.coerce && typeof value === "string" && value.trim() !== "") {
      try {
        const parsed = JSON.parse(value);
        if (Array.isArray(parsed)) {
          addRepair(ctx, path, "JSON 字符串已解析为数组");
          return { ok: true, value: parsed };
        }
      } catch {
        // fallthrough
      }
    }
    return { ok: false, value };
  }
  // 未知 type：不拦截（避免坏 schema 把合法调用全拒掉）
  return { ok: true, value };
}

function checkFormat(format: string, value: string): boolean {
  switch (format) {
    case "email":
      return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value);
    case "uuid":
      return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value);
    case "uri":
      try {
        const url = new URL(value);
        return Boolean(url.protocol);
      } catch {
        return false;
      }
    case "date": {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
      const [y, m, d] = value.split("-").map(Number);
      const dt = new Date(Date.UTC(y, m - 1, d));
      return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
    }
    case "time":
      return /^(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.\d+)?)?(?:Z|[+-]\d{2}:\d{2})?$/i.test(value);
    case "date-time":
      return (
        /^\d{4}-\d{2}-\d{2}[Tt ](?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})?$/i.test(value) &&
        !Number.isNaN(Date.parse(value))
      );
    case "ipv4":
      return /^(?:(?:25[0-5]|2[0-4]\d|1?\d?\d)\.){3}(?:25[0-5]|2[0-4]\d|1?\d?\d)$/.test(value);
    case "ipv6":
      return (
        /^[0-9a-f:.]+$/i.test(value) &&
        value.includes(":") &&
        value.split("::").length <= 2 &&
        value.split(":").filter((seg) => seg.length > 0 && !/^[0-9a-f]{1,4}$/i.test(seg)).length === 0
      );
    case "ip":
      return checkFormat("ipv4", value) || checkFormat("ipv6", value);
    default:
      // 未识别的 format 不拒绝（可能是上游扩展格式）
      return true;
  }
}

function coerceEnumValue(schemaEnum: unknown[], value: unknown, path: string, ctx: ValidationContext): { ok: boolean; value: unknown } {
  if (schemaEnum.some((item) => deepEqual(item, value))) return { ok: true, value };
  if (!ctx.coerce || typeof value !== "string") return { ok: false, value };
  const trimmed = value.trim();
  if (trimmed === "") return { ok: false, value };
  // 仅在 enum 单一原始类型时尝试标量换算，避免 "1" 误配数字与字符串并存的 enum。
  const kinds = new Set(schemaEnum.map((item) => typeOfValue(item)));
  if (kinds.size === 1) {
    const kind = [...kinds][0];
    if (kind === "number" || kind === "integer") {
      const parsed = Number(trimmed);
      if (Number.isFinite(parsed) && schemaEnum.some((item) => deepEqual(item, parsed))) {
        addRepair(ctx, path, `字符串 "${value}" 已转为枚举值 ${parsed}`);
        return { ok: true, value: parsed };
      }
    } else if (kind === "boolean") {
      const lower = trimmed.toLowerCase();
      if (lower === "true" || lower === "false") {
        const parsed = lower === "true";
        if (schemaEnum.some((item) => deepEqual(item, parsed))) {
          addRepair(ctx, path, `字符串 "${value}" 已转为枚举值 ${parsed}`);
          return { ok: true, value: parsed };
        }
      }
    } else if (kind === "string") {
      // string enum 不做大小写/trim 猜测
    }
  }
  return { ok: false, value };
}

function validateNode(
  schema: unknown,
  value: unknown,
  path: string,
  ctx: ValidationContext,
  depth: number,
): unknown {
  if (depth > MAX_DEPTH) {
    addError(ctx, path, `参数嵌套超过 ${MAX_DEPTH} 层`);
    return value;
  }
  if (schema === undefined || schema === null || schema === true) return value;
  if (schema === false) {
    addError(ctx, path, "schema 不允许任何值");
    return value;
  }
  if (!isSchemaObject(schema)) return value;

  // anyOf：逐分支试探（用独立 ctx），命中的分支的 repair 合并回来。
  if (Array.isArray(schema.anyOf)) {
    for (const option of schema.anyOf) {
      const trial: ValidationContext = { ...ctx, errors: [], repairs: [], truncated: false };
      // 每个分支在副本上试探，避免失败分支的类型修复/对象字段改动污染下一个分支。
      const normalized = validateNode(option, cloneValue(value), path, trial, depth + 1);
      if (trial.errors.length === 0) {
        ctx.repairs.push(...trial.repairs);
        return normalized;
      }
    }
    addError(ctx, path, `值 ${JSON.stringify(value)} 不符合 anyOf 任一分支`);
    return value;
  }

  // type 也可能是数组（手写 JSON Schema 常见）；逐类型试探。
  if (Array.isArray(schema.type)) {
    for (const typeOption of schema.type as unknown[]) {
      if (typeof typeOption !== "string") continue;
      const trial: ValidationContext = { ...ctx, errors: [], repairs: [], truncated: false };
      const branch = { ...schema, type: typeOption } as JsonSchema;
      const normalized = validateNode(branch, cloneValue(value), path, trial, depth + 1);
      if (trial.errors.length === 0) {
        ctx.repairs.push(...trial.repairs);
        return normalized;
      }
    }
    addError(ctx, path, `类型应为 ${(schema.type as unknown[]).join(" | ")}，实际为 ${typeOfValue(value)}`);
    return value;
  }

  // enum 优先于 type 修复（例如 enum:[2] 但未写 type 时会走 enum 标量换算）。
  if (Array.isArray(schema.enum)) {
    const checked = coerceEnumValue(schema.enum, value, path, ctx);
    if (!checked.ok) {
      addError(ctx, path, `值 ${JSON.stringify(value)} 不在允许的枚举内（${schema.enum.map((v) => JSON.stringify(v)).join(", ")}）`);
      return value;
    }
    value = checked.value;
  }

  const expectedType = typeof schema.type === "string" ? schema.type : undefined;
  if (expectedType) {
    const coerced = coerceScalar(expectedType, value, path, ctx);
    if (!coerced.ok) {
      addError(ctx, path, `类型应为 ${expectedType}，实际为 ${typeOfValue(value)}`);
      return value;
    }
    value = coerced.value;
    if (expectedType === "integer" && typeof value === "number" && !Number.isInteger(value)) {
      addError(ctx, path, `应为整数，实际为 ${value}`);
      return value;
    }
  }

  if (typeof value === "string") {
    const length = [...value].length;
    if (typeof schema.minLength === "number" && length < schema.minLength) {
      addError(ctx, path, `字符串长度 ${length} 小于最小值 ${schema.minLength}`);
    }
    if (typeof schema.maxLength === "number" && length > schema.maxLength) {
      addError(ctx, path, `字符串长度 ${length} 大于最大值 ${schema.maxLength}`);
    }
    if (typeof schema.pattern === "string") {
      try {
        const re = new RegExp(schema.pattern);
        if (!re.test(value)) addError(ctx, path, `字符串不匹配正则 ${schema.pattern}`);
      } catch {
        // 坏 pattern 不应反向拒绝合法调用；保持与转换器一致的容错
      }
    }
    if (typeof schema.format === "string" && !checkFormat(schema.format, value)) {
      addError(ctx, path, `字符串不符合 ${schema.format} 格式`);
    }
  }

  if (typeof value === "number") {
    if (typeof schema.minimum === "number" && value < schema.minimum) {
      addError(ctx, path, `数值 ${value} 小于最小值 ${schema.minimum}`);
    }
    if (typeof schema.maximum === "number" && value > schema.maximum) {
      addError(ctx, path, `数值 ${value} 大于最大值 ${schema.maximum}`);
    }
    if (typeof schema.exclusiveMinimum === "number" && value <= schema.exclusiveMinimum) {
      addError(ctx, path, `数值 ${value} 必须大于 ${schema.exclusiveMinimum}`);
    }
    if (typeof schema.exclusiveMaximum === "number" && value >= schema.exclusiveMaximum) {
      addError(ctx, path, `数值 ${value} 必须小于 ${schema.exclusiveMaximum}`);
    }
    if (typeof schema.multipleOf === "number" && schema.multipleOf > 0) {
      const quotient = value / schema.multipleOf;
      if (Math.abs(quotient - Math.round(quotient)) > 1e-9) {
        addError(ctx, path, `数值 ${value} 不是 ${schema.multipleOf} 的倍数`);
      }
    }
  }

  if (Array.isArray(value)) {
    if (typeof schema.minItems === "number" && value.length < schema.minItems) {
      addError(ctx, path, `数组长度 ${value.length} 小于最小值 ${schema.minItems}`);
    }
    if (typeof schema.maxItems === "number" && value.length > schema.maxItems) {
      addError(ctx, path, `数组长度 ${value.length} 大于最大值 ${schema.maxItems}`);
    }
    if (schema.items !== undefined) {
      for (let i = 0; i < value.length; i++) {
        value[i] = validateNode(schema.items, value[i], `${path}[${i}]`, ctx, depth + 1);
      }
    }
    return value;
  }

  if (isPlainObject(value)) {
    const required = Array.isArray(schema.required) ? schema.required.filter((k): k is string => typeof k === "string") : [];
    for (const key of required) {
      if (!Object.prototype.hasOwnProperty.call(value, key) || value[key] === undefined) {
        addError(ctx, `${path}.${key}`, "缺少必填字段");
      }
    }
    const properties = isPlainObject(schema.properties) ? (schema.properties as Record<string, unknown>) : {};
    for (const key of Object.keys(value)) {
      const childPath = `${path}.${key}`;
      if (Object.prototype.hasOwnProperty.call(properties, key)) {
        if (value[key] !== undefined) {
          value[key] = validateNode(properties[key], value[key], childPath, ctx, depth + 1);
        }
        continue;
      }
      const additional = schema.additionalProperties;
      if (additional === false) {
        if (ctx.stripUnknown) {
          delete value[key];
          addRepair(ctx, childPath, "已移除未声明字段");
        } else {
          addError(ctx, childPath, "不允许的额外字段（additionalProperties=false）");
        }
      } else if (isSchemaObject(additional)) {
        value[key] = validateNode(additional, value[key], childPath, ctx, depth + 1);
      }
    }
    return value;
  }

  return value;
}

/**
 * 校验并（可选）修复工具入参。
 * rawArgs 可为对象，或模型常见的 JSON 字符串；undefined/null/空串视为 `{}`。
 */
export function validateToolArguments(
  schema: unknown,
  rawArgs: unknown,
  options: ToolArgumentValidationOptions = {},
): ToolArgumentValidationResult {
  const ctx: ValidationContext = {
    coerce: options.coerce ?? true,
    stripUnknown: options.stripUnknown ?? false,
    maxErrors: Math.max(1, options.maxErrors ?? 8),
    errors: [],
    repairs: [],
    truncated: false,
  };

  let parsed: unknown = rawArgs;
  if (rawArgs === undefined || rawArgs === null || rawArgs === "") {
    parsed = {};
  } else if (typeof rawArgs === "string") {
    try {
      parsed = JSON.parse(rawArgs);
    } catch (err) {
      return {
        ok: false,
        value: rawArgs,
        errors: [`$: 参数不是合法 JSON：${err instanceof Error ? err.message : String(err)}`],
        repairs: [],
      };
    }
  }

  // 深拷贝对象/数组，避免修复/剥离直接改动调用方持有的原始入参。
  let working = parsed;
  try {
    working = parsed === undefined ? undefined : structuredClone(parsed);
  } catch {
    // 不可克隆（含函数等）：保留原值，校验仍会按结构处理
  }

  const value = validateNode(schema, working, "$", ctx, 0);
  return { ok: ctx.errors.length === 0, value, errors: ctx.errors, repairs: ctx.repairs };
}
