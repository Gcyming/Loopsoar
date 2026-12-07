/**
 * 请求头模板与供应商默认头。
 *
 * 两条都来自真实故障：
 *   · OpenCode Go 缺 x-opencode-session 直接 400（不是所有网关都宽容）；
 *   · 模板变量没渲染就发出去，等于发了一个字面量 `{{sessionId}}`。
 */
import { describe, expect, it } from "vitest";
import {
  providerDefaultHeaders,
  renderHeaderTemplates,
  unknownHeaderTemplateVariables,
} from "../../packages/mobile-host/src/headerTemplates.js";

describe("供应商默认头", () => {
  it("OpenCode 网关自动带上 session 头", () => {
    const headers = providerDefaultHeaders("x", "https://opencode.ai/inference/go/v1");
    expect(headers["x-opencode-session"]).toBe("{{sessionId}}");
    expect(headers["User-Agent"]).toBe("Loopsoar/1.0");
  });

  it("普通网关不塞任何东西", () => {
    expect(providerDefaultHeaders("x", "https://api.example.com/v1")).toEqual({});
  });
});

describe("模板渲染", () => {
  const vars = { sessionId: "s-1", model: "m-1", requestId: "r-1", timestamp: "t" };

  it("已知变量替换成运行时值", () => {
    const out = renderHeaderTemplates({ "x-opencode-session": "{{sessionId}}" }, vars);
    expect(out["x-opencode-session"]).toBe("s-1");
  });

  it("未知变量原样保留（避免误删鉴权值）", () => {
    const out = renderHeaderTemplates({ "x-key": "{{secret}}" }, vars);
    expect(out["x-key"]).toBe("{{secret}}");
    expect(unknownHeaderTemplateVariables({ "x-key": "{{secret}}" })).toEqual(["secret"]);
  });

  it("没有变量的值原样输出", () => {
    expect(renderHeaderTemplates({ "x-a": "plain" }, vars)).toEqual({ "x-a": "plain" });
  });
});
