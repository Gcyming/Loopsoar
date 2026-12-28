/**
 * 工具协议层升级回归：
 * - JSON Schema 校验、有限类型修复、未知字段拒绝/剥离；
 * - 新增 ZodNativeEnum / ZodTuple / ZodIntersection 转换；
 * - 工具注册表元数据（只读/并发/风险/结果上限）、稳定排序与描述瘦身、validateCall；
 * - classifyCommand 不再被 echo/ls 子串或重定向误判 readonly。
 */
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { zodToJsonSchema } from "../../packages/core/src/tools/jsonSchema.ts";
import { validateToolArguments } from "../../packages/core/src/tools/jsonSchemaValidation.ts";
import {
  DEFAULT_TOOL_RESULT_MAX_CHARS,
  ToolRegistry,
  deriveToolMetadata,
  slimToolDescription,
  type ToolDefinition,
} from "../../packages/core/src/tools/registry.ts";
import { classifyCommand } from "../../packages/core/src/tools/classifier.ts";

const toolSchema = z.object({
  path: z.string().min(1),
  limit: z.number().int().min(1).max(100).optional(),
  flag: z.boolean().optional(),
  tags: z.array(z.string()).optional(),
  mode: z.enum(["fast", "slow"]).optional(),
  email: z.string().email().optional(),
  meta: z.object({ name: z.string() }).optional(),
});
const schema = zodToJsonSchema(toolSchema).schema;

function tool(overrides: Partial<ToolDefinition> & Pick<ToolDefinition, "name">): ToolDefinition {
  return {
    description: `${overrides.name} 工具`,
    permissions: { read: true },
    schema: z.object({}),
    execute: async () => ({ ok: true, content: "" }),
    ...overrides,
  };
}

describe("validateToolArguments：严格校验与有限修复", () => {
  it("必填缺失、未知字段默认拒绝（不修改原对象）", () => {
    const missing = validateToolArguments(schema, { limit: "5" });
    expect(missing.ok).toBe(false);
    expect(missing.errors.some((e) => e.includes("$.path") && e.includes("必填"))).toBe(true);
    // 独立字段仍可修复并上报（ok=false 时 repairs 不保证为空）
    expect(missing.repairs.some((r) => r.includes("$.limit"))).toBe(true);

    const raw = { path: "a", extra: 1 };
    const extra = validateToolArguments(schema, raw);
    expect(extra.ok).toBe(false);
    expect(extra.errors.some((e) => e.includes("$.extra") && e.includes("额外字段"))).toBe(true);
    expect(extra.value).toEqual({ path: "a", extra: 1 });
    expect(raw).toEqual({ path: "a", extra: 1 });
  });

  it("stripUnknown=true 剥离未知字段并记录 repair", () => {
    const result = validateToolArguments(
      schema,
      { path: "a", extra: 1 },
      { stripUnknown: true },
    );
    expect(result.ok).toBe(true);
    expect(result.value).toEqual({ path: "a" });
    expect(result.repairs.some((r) => r.includes("$.extra") && r.includes("已移除"))).toBe(true);

    // 校验/修复仍作用于副本，不修改调用方入参
    const raw = { path: "a", limit: "3", extra: true };
    const repaired = validateToolArguments(schema, raw, { stripUnknown: true });
    expect(repaired.ok).toBe(true);
    expect(repaired.value).toEqual({ path: "a", limit: 3 });
    expect(raw).toEqual({ path: "a", limit: "3", extra: true });
  });

  it("标量/JSON 字符串修复：数字、布尔、数组、对象、根 JSON 字符串", () => {
    const raw = JSON.stringify({
      path: 123,
      limit: "5",
      flag: "true",
      tags: '["x","y"]',
      meta: '{"name":"n"}',
      email: "a@b.com",
    });
    const result = validateToolArguments(schema, raw);
    expect(result.ok).toBe(true);
    expect(result.value).toEqual({
      path: "123",
      limit: 5,
      flag: true,
      tags: ["x", "y"],
      meta: { name: "n" },
      email: "a@b.com",
    });
    for (const field of ["path", "limit", "flag", "tags", "meta"]) {
      expect(result.repairs.some((r) => r.includes(`$.${field}`))).toBe(true);
    }
  });

  it("不做危险猜测：小数 integer、布尔非 true/false、非法枚举/格式/JSON 一律拒绝", () => {
    const badNumber = validateToolArguments(schema, { path: "a", limit: 5.5 });
    expect(badNumber.ok).toBe(false);
    expect(badNumber.errors.some((e) => e.includes("整数"))).toBe(true);

    expect(validateToolArguments(schema, { path: "a", limit: true }).ok).toBe(false);
    expect(validateToolArguments(schema, { path: "a", flag: "yes" }).ok).toBe(false);
    expect(validateToolArguments(schema, { path: "a", tags: "not-json" }).ok).toBe(false);
    expect(validateToolArguments(schema, { path: "a", mode: "turbo" }).ok).toBe(false);
    expect(validateToolArguments(schema, { path: "a", email: "not-mail" }).ok).toBe(false);
    expect(validateToolArguments(schema, { path: "" }).ok).toBe(false);
    expect(validateToolArguments(schema, { path: "a", limit: 0 }).ok).toBe(false);
    expect(validateToolArguments(schema, { path: "a", limit: 101 }).ok).toBe(false);
  });

  it("coerce=false 关闭类型修复；嵌套对象与数组元素路径准确", () => {
    expect(validateToolArguments(schema, { path: 1 }, { coerce: false }).ok).toBe(false);
    expect(validateToolArguments(schema, { path: 1 }).ok).toBe(true);

    const nested = validateToolArguments(schema, { path: "a", meta: {} });
    expect(nested.ok).toBe(false);
    expect(nested.errors.some((e) => e.includes("$.meta.name"))).toBe(true);

    const arrayRepair = validateToolArguments(schema, { path: "a", tags: ["ok", 5] });
    expect(arrayRepair.ok).toBe(true);
    expect(arrayRepair.value).toEqual({ path: "a", tags: ["ok", "5"] });
    expect(arrayRepair.repairs.some((r) => r.includes("$.tags[1]"))).toBe(true);

    const arrayBad = validateToolArguments(schema, { path: "a", tags: ["ok", false] });
    expect(arrayBad.ok).toBe(false);
    expect(arrayBad.errors.some((e) => e.includes("$.tags[1]"))).toBe(true);
  });

  it("nullable / union（anyOf）与非 JSON 字符串", () => {
    const nullable = zodToJsonSchema(z.object({ v: z.string().nullable() })).schema;
    expect(validateToolArguments(nullable, { v: null }).ok).toBe(true);
    expect(validateToolArguments(nullable, { v: "x" }).ok).toBe(true);
    expect(validateToolArguments(nullable, { v: true }).ok).toBe(false);
    const coerced = validateToolArguments(nullable, { v: 8 });
    expect(coerced.ok).toBe(true);
    expect(coerced.value).toEqual({ v: "8" });
    expect(coerced.repairs).toHaveLength(1);

    const badJson = validateToolArguments(schema, "{broken");
    expect(badJson.ok).toBe(false);
    expect(badJson.errors[0]).toContain("不是合法 JSON");
  });
});

describe("JSON Schema 转换：NativeEnum / Tuple / Intersection", () => {
  enum Color {
    Red = "red",
    Blue = "blue",
  }
  enum Level {
    Low,
    High,
  }

  it("NativeEnum 保留值集合，Tuple 输出定长 items anyOf，Intersection 合并 object", () => {
    const res = zodToJsonSchema(
      z.object({
        color: z.nativeEnum(Color),
        level: z.nativeEnum(Level),
        pair: z.tuple([z.string(), z.number()]),
        both: z.intersection(
          z.object({ a: z.string() }),
          z.object({ b: z.number(), c: z.boolean().optional() }),
        ),
      }),
    );
    expect(res.warnings).toEqual([]);
    expect(res.schema.properties?.color).toEqual({ type: "string", enum: ["red", "blue"] });
    expect(res.schema.properties?.level).toEqual({ type: "number", enum: [0, 1] });
    expect(res.schema.properties?.pair).toEqual({
      type: "array",
      items: { anyOf: [{ type: "string" }, { type: "number" }] },
      minItems: 2,
      maxItems: 2,
    });
    expect(res.schema.properties?.both).toEqual({
      type: "object",
      properties: { a: { type: "string" }, b: { type: "number" }, c: { type: "boolean" } },
      required: ["a", "b"],
      additionalProperties: false,
    });
  });

  it("Intersection 同名属性约束冲突时不静默覆盖，降级 object 并记录 warning", () => {
    const res = zodToJsonSchema(
      z.object({
        both: z.intersection(z.object({ a: z.string() }), z.object({ a: z.number() })),
      }),
    );
    expect(res.schema.properties?.both).toEqual({ type: "object" });
    expect(res.warnings.some((w) => w.path === "both" && w.typeName === "ZodIntersection")).toBe(true);
  });
});

describe("ToolRegistry 元数据、排序、描述瘦身与 validateCall", () => {
  it("默认推导只读/并发/风险/结果上限，并尊重显式覆盖", () => {
    const read = tool({ name: "z_read", permissions: { read: true } });
    expect(deriveToolMetadata(read)).toEqual({
      name: "z_read",
      readOnly: true,
      concurrencySafe: true,
      risk: "low",
      maxResultChars: DEFAULT_TOOL_RESULT_MAX_CHARS,
    });

    expect(deriveToolMetadata(tool({ name: "term", permissions: { terminal: true } }))).toMatchObject({
      readOnly: false,
      concurrencySafe: false,
      risk: "high",
    });
    expect(deriveToolMetadata(tool({ name: "net", permissions: { network: true } }))).toMatchObject({
      readOnly: false,
      concurrencySafe: false,
      risk: "medium",
    });
    // read + write → 不能当只读/并发安全
    expect(deriveToolMetadata(tool({ name: "rw", permissions: { read: true, write: true } }))).toMatchObject({
      readOnly: false,
      concurrencySafe: false,
      risk: "high",
    });
    expect(
      deriveToolMetadata(
        tool({
          name: "override",
          permissions: { read: true },
          risk: "critical",
          concurrencySafe: false,
          maxResultChars: 500,
        }),
      ),
    ).toEqual({
      name: "override",
      readOnly: true,
      concurrencySafe: false,
      risk: "critical",
      maxResultChars: 500,
    });
  });

  it("toolSchemas 默认按名稳定排序、可关闭排序、按 toolsOnly 过滤；描述瘦身", () => {
    const reg = new ToolRegistry();
    reg.register(tool({ name: "z_read" }));
    reg.register(tool({ name: "a_term", permissions: { terminal: true } }));
    reg.register(tool({ name: "m_net", permissions: { network: true }, description: "网络\t工具" }));
    reg.register(
      tool({
        name: "m_override",
        description: "很长的说明。".repeat(80),
        permissions: { read: true },
      }),
    );

    const sorted = reg.toolSchemas();
    expect(sorted.map((s) => s.function.name)).toEqual(["a_term", "m_net", "m_override", "z_read"]);
    const net = sorted.find((s) => s.function.name === "m_net")!;
    expect(net.function.description).toBe("网络 工具");
    const longDesc = sorted.find((s) => s.function.name === "m_override")!.function.description;
    expect([...longDesc].length).toBeLessThanOrEqual(320);
    expect(longDesc.endsWith("…")).toBe(true);
    expect(longDesc).toContain("很长的说明。");

    expect(reg.toolSchemas(undefined, { sort: false }).map((s) => s.function.name)).toEqual([
      "z_read",
      "a_term",
      "m_net",
      "m_override",
    ]);
    expect(reg.toolSchemas(["z_read", "m_net"]).map((s) => s.function.name)).toEqual(["m_net", "z_read"]);
    expect(reg.toolSchemas(["z_read", "m_net"], { sort: false }).map((s) => s.function.name)).toEqual([
      "z_read",
      "m_net",
    ]);

    expect(slimToolDescription("  a \n\t b  ", 100)).toBe("a b");
    expect(slimToolDescription("abcdef", 3)).toBe("ab…");
    expect(slimToolDescription("  a \n b ", 0)).toBe("a b");
  });

  it("validateCall：修复/拒绝策略、缺失工具、schema 降级不受调用次数污染", () => {
    const reg = new ToolRegistry();
    reg.register(tool({ name: "v_tool", schema: toolSchema }));
    reg.register(tool({ name: "z_read" }));
    expect(reg.metadata("v_tool")).toMatchObject({ readOnly: true, concurrencySafe: true, risk: "low" });
    expect(reg.metadata("missing")).toBeUndefined();

    const repaired = reg.validateCall("v_tool", { path: "a", limit: "3" });
    expect(repaired).toMatchObject({ found: true, ok: true, value: { path: "a", limit: 3 } });
    expect(repaired.repairs.some((r) => r.includes("$.limit"))).toBe(true);

    const rejected = reg.validateCall("v_tool", { limit: 0, extra: true });
    expect(rejected.found).toBe(true);
    expect(rejected.ok).toBe(false);
    expect(rejected.errors.some((e) => e.includes("$.path"))).toBe(true);
    expect(rejected.errors.some((e) => e.includes("$.limit"))).toBe(true);
    expect(rejected.errors.some((e) => e.includes("$.extra"))).toBe(true);

    const stripped = reg.validateCall("v_tool", { path: "a", extra: true }, { stripUnknown: true });
    expect(stripped.ok).toBe(true);
    expect(stripped.value).toEqual({ path: "a" });
    expect(stripped.repairs.some((r) => r.includes("$.extra"))).toBe(true);

    const noCoerce = reg.validateCall("v_tool", { path: 1 }, { coerce: false });
    expect(noCoerce.ok).toBe(false);
    expect(noCoerce.errors.some((e) => e.includes("$.path"))).toBe(true);

    const missing = reg.validateCall("nope", {});
    expect(missing).toMatchObject({ found: false, ok: false });
    expect(missing.errors[0]).toContain("工具未注册");

    // validateCall 不写入 toolSchemas 的 warnings 状态
    expect(reg.getSchemaWarnings()).toEqual([]);
  });
});

describe("classifyCommand：只读判定按整条命令分段", () => {
  it("重定向/链接写命令/子串伪装不再 readonly；纯只读全段才放行", () => {
    expect(classifyCommand("echo hi > out.txt")).toBe("confirm");
    expect(classifyCommand("ls && rm -rf node_modules")).toBe("confirm");
    expect(classifyCommand("catalog --delete")).toBe("confirm");
    expect(classifyCommand("cat file.txt $(rm x)")).toBe("confirm");
    expect(classifyCommand("echo `rm x`")).toBe("confirm");
    expect(classifyCommand("cat /etc/hosts; pwd")).toBe("readonly");
    expect(classifyCommand("echo hello")).toBe("readonly");
    expect(classifyCommand("rm -rf /")).toBe("block");
    // 只读判定不得穿透 sudo/env 等包装器，也不把新扩的读文件命令自动放行。
    expect(classifyCommand("sudo cat /etc/hosts")).toBe("confirm");
    expect(classifyCommand("env FOO=1 cat /etc/hosts")).toBe("confirm");
    expect(classifyCommand("xargs cat")).toBe("confirm");
    expect(classifyCommand("head -c 200 /root/.ssh/id_rsa")).toBe("confirm");
  });
});
