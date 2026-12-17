/**
 * 新增工具族的纯逻辑测试：轨迹统计、规则求值、文档转换、技能导入。
 */
import { describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";
import { summarizeTrace } from "../../packages/mobile-host/src/traceTools.ts";
import { evaluateRule, parseCsv, parseJsonl } from "../../packages/mobile-host/src/praxisTools.ts";
import { createSkillTools } from "../../packages/mobile-host/src/skillTools.ts";
import { createPraxisAndOfficeTools } from "../../packages/mobile-host/src/praxisTools.ts";

describe("轨迹统计", () => {
  it("按 callId 配对算耗时、统计失败", () => {
    const stats = summarizeTrace([
      { type: "turn/start", ts: 0 },
      // 真实 journal 的字段名：toolCallId / toolName，结果在 data.result.ok
      { type: "tool/call", ts: 10, data: { toolCallId: "c1", toolName: "file_read" } },
      { type: "tool/result", ts: 40, data: { toolCallId: "c1", toolName: "file_read", result: { ok: true } } },
      { type: "tool/call", ts: 50, data: { toolCallId: "c2", toolName: "file_read" } },
      { type: "tool/result", ts: 70, data: { toolCallId: "c2", toolName: "file_read", result: { ok: false } } },
    ]);
    expect(stats.turns).toBe(1);
    expect(stats.toolCalls).toBe(2);
    expect(stats.failures).toBe(1);
    const row = stats.perTool.find((item) => item.name === "file_read");
    expect(row?.calls).toBe(2);
    expect(row?.maxMs).toBe(30);
  });

  it("空轨迹不报错", () => {
    expect(summarizeTrace([]).toolCalls).toBe(0);
  });
});

describe("规则求值", () => {
  const csv = "城市,等级,复购\n上海,gold,true\n上海,silver,false\n北京,gold,true\n";

  it("CSV 解析带表头", () => {
    const table = parseCsv(csv, ",");
    expect(table.headers).toEqual(["城市", "等级", "复购"]);
    expect(table.rows).toHaveLength(3);
  });

  it("规则预测目标列：命中与反驳都算得对", () => {
    const table = parseCsv(csv, ",");
    // 规则「城市是上海」预测「复购」：第 1 行对（上海+true），第 2 行错（上海+false），第 3 行错（北京+true）
    const outcome = evaluateRule(table, "is(城市,上海)");
    expect(outcome.verified).toBe(1);
    expect(outcome.refuted).toBe(2);
    expect(outcome.counterExamples.length).toBe(2);
  });

  it("规则与目标列完全吻合时全部命中", () => {
    const table = parseCsv(csv, ",");
    const outcome = evaluateRule(table, "is(等级,gold)");
    expect(outcome.refuted).toBe(0);
    expect(outcome.verified).toBe(3);
  });

  it("条件缺失时算「无法判定」，不算反例", () => {
    const table = parseCsv("a,b,y\n1,2,true\n", ",");
    const outcome = evaluateRule(table, "is(不存在的列,值)");
    expect(outcome.unknown).toBe(1);
    expect(outcome.refuted).toBe(0);
  });

  it("JSONL 解析", () => {
    const table = parseJsonl('{"a":1,"y":true}\n{"a":2,"y":false}\n');
    expect(table.rows).toHaveLength(2);
    expect(table.headers).toContain("y");
  });
});

function makeZip(files) {
  const locals = [];
  const centrals = [];
  let offset = 0;
  for (const [name, content] of Object.entries(files)) {
    const data = Buffer.from(content, "utf8");
    const def = zlib.deflateRawSync(data);
    const nb = Buffer.from(name, "utf8");
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(8, 8);
    local.writeUInt32LE(def.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(nb.length, 26);
    locals.push(local, nb, def);
    const c = Buffer.alloc(46);
    c.writeUInt32LE(0x02014b50, 0);
    c.writeUInt16LE(20, 4);
    c.writeUInt16LE(20, 6);
    c.writeUInt16LE(8, 10);
    c.writeUInt32LE(def.length, 20);
    c.writeUInt32LE(data.length, 24);
    c.writeUInt16LE(nb.length, 28);
    c.writeUInt32LE(offset, 42);
    centrals.push(c, nb);
    offset += local.length + nb.length + def.length;
  }
  const cb = Buffer.concat(centrals);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(Object.keys(files).length, 8);
  eocd.writeUInt16LE(Object.keys(files).length, 10);
  eocd.writeUInt32LE(cb.length, 12);
  eocd.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, cb, eocd]);
}

describe("office_convert", () => {
  it("docx → txt 落在工作区内", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "ls-conv-"));
    const source = path.join(root, "a.docx");
    fs.writeFileSync(source, makeZip({ "word/document.xml": "<w:p><w:r><w:t>正文内容</w:t></w:r></w:p>" }));
    const tool = new Map(createPraxisAndOfficeTools({ workspaceRoot: () => root }).map((t) => [t.name, t])).get("office_convert");
    const result = await tool.execute({ agentId: "a", platform: {}, params: { path: source, to: "txt" } });
    expect(result.ok).toBe(true);
    expect(fs.readFileSync(path.join(root, "a.txt"), "utf8")).toContain("正文内容");
  });

  it("输出越界被拒绝", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "ls-conv2-"));
    const source = path.join(root, "a.docx");
    fs.writeFileSync(source, makeZip({ "word/document.xml": "<w:p><w:r><w:t>x</w:t></w:r></w:p>" }));
    const tool = new Map(createPraxisAndOfficeTools({ workspaceRoot: () => root }).map((t) => [t.name, t])).get("office_convert");
    const result = await tool.execute({ agentId: "a", platform: {}, params: { path: source, to: "txt", output: "../escape.txt" } });
    expect(result.ok).toBe(false);
    expect(result.error).toBe("outside_workspace");
  });
});

describe("技能导入", () => {
  it("导入含 SKILL.md 的目录；重复导入默认拒绝", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "ls-skill-"));
    const skillsDir = path.join(root, "skills");
    const source = path.join(root, "my-skill");
    fs.mkdirSync(source);
    fs.writeFileSync(path.join(source, "SKILL.md"), "# 我的技能\n");
    const tools = new Map(createSkillTools({ skillsDir, workspaceRoot: () => root }).map((t) => [t.name, t]));
    const importTool = tools.get("skill_import");
    const first = await importTool.execute({ agentId: "a", platform: {}, params: { path: source } });
    expect(first.ok).toBe(true);
    const second = await importTool.execute({ agentId: "a", platform: {}, params: { path: source } });
    expect(second.ok).toBe(false);
    expect(second.error).toBe("exists");
  });

  it("没有 SKILL.md 时明确报错", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "ls-skill2-"));
    const source = path.join(root, "not-skill");
    fs.mkdirSync(source);
    const tools = new Map(createSkillTools({ skillsDir: path.join(root, "s"), workspaceRoot: () => root }).map((t) => [t.name, t]));
    const result = await tools.get("skill_import").execute({ agentId: "a", platform: {}, params: { path: source } });
    expect(result.ok).toBe(false);
    expect(result.error).toBe("not_skill");
  });
});
