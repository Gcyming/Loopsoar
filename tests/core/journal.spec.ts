/**
 * 运行日志（JSONL）：可续写、可检测坏行、可检测缺口。
 *
 * 这三件事决定「崩溃后能不能恢复」：
 *   · 半行（崩溃）必须被识别为坏行，而不是让整份日志不可读；
 *   · 缺号必须被报出来（gaps），否则 UI 会以为「中间什么都没发生」；
 *   · 续写必须去重，且重叠段内容不一致时要报冲突（说明写入了另一份历史）。
 */
import { describe, expect, it } from "vitest";
import { EventLog } from "../../packages/core/src/engine/events.ts";
import { appendEventStream, planAppend, readJournal, serializeEvent } from "../../packages/core/src/engine/journal.ts";

function makeLog(count: number) {
  const log = new EventLog({ now: () => 1000 });
  for (let i = 0; i < count; i++) log.append("assistant/delta", "s1", { text: `t${i}` });
  return log;
}

describe("readJournal", () => {
  it("正常文件：按 seq 排序返回，无缺口无坏行", () => {
    const log = makeLog(3);
    const text = log.all().map(serializeEvent).join("\n");
    const result = readJournal(text);
    expect(result.events.map((event) => event.seq)).toEqual([1, 2, 3]);
    expect(result.lastSeq).toBe(3);
    expect(result.corrupt).toEqual([]);
    expect(result.gaps).toEqual([]);
  });

  it("崩溃留下的半行 → 记为坏行，其余照常可读", () => {
    const log = makeLog(2);
    const good = log.all().map(serializeEvent).join("\n");
    const result = readJournal(`${good}\n{"seq":3,"type":"assistant/del`);
    expect(result.events).toHaveLength(2);
    expect(result.corrupt).toHaveLength(1);
    expect(result.corrupt[0]?.error).toContain("JSON");
    expect(result.lastSeq).toBe(2);
  });

  it("缺号 → gaps 报出闭区间", () => {
    const log = makeLog(4);
    const all = log.all().map(serializeEvent);
    const text = [all[0], all[3]].join("\n");
    const result = readJournal(text);
    expect(result.gaps).toEqual([[2, 3]]);
    expect(result.lastSeq).toBe(4);
  });

  it("形状不合法的行 → 坏行（不猜、不修补）", () => {
    const result = readJournal('{"seq":"1","type":"x"}');
    expect(result.events).toHaveLength(0);
    expect(result.corrupt[0]?.error).toContain("形状");
  });

  it("空文件 → 空结果（不报错）", () => {
    expect(readJournal("")).toEqual({ events: [], corrupt: [], lastSeq: 0, gaps: [] });
  });

  it("按会话拆分的日志：seq 合法跳号，contiguousSeq=false 时不误报缺口", () => {
    const log = makeLog(4);
    const all = log.all().map(serializeEvent);
    const text = [all[0], all[2], all[3]].join("\n");
    expect(readJournal(text).gaps).toEqual([[2, 2]]);
    const sparse = readJournal(text, { contiguousSeq: false });
    expect(sparse.gaps).toEqual([]);
    expect(sparse.events.map((event) => event.seq)).toEqual([1, 3, 4]);
  });

  it("同一 seq 重复出现 → 坏行，不静默重复返回", () => {
    const log = makeLog(2);
    const all = log.all().map(serializeEvent);
    const result = readJournal([all[0], all[1], all[1]].join("\n"));
    expect(result.events.map((event) => event.seq)).toEqual([1, 2]);
    expect(result.corrupt).toHaveLength(1);
    expect(result.corrupt[0]?.error).toContain("重复");
  });
});

describe("planAppend", () => {
  it("只写新帧；重复帧被跳过", () => {
    const log = makeLog(3);
    const existing = log.all().slice(0, 2);
    const plan = planAppend(existing, log.all());
    expect(plan.write.map((event) => event.seq)).toEqual([3]);
    expect(plan.skipped).toBe(2);
    expect(plan.conflicts).toBe(0);
  });

  it("同一 seq 内容不同 → conflicts（说明不是同一份日志）", () => {
    const log = makeLog(2);
    const existing = log.all();
    const tampered = { ...existing[0]!, data: { text: "被别人改过" } };
    const plan = planAppend(existing, [tampered]);
    expect(plan.conflicts).toBe(1);
    expect(plan.write).toHaveLength(0);
  });

  it("补写中间缺口（落在已存区间的空洞）", () => {
    const log = makeLog(3);
    const all = log.all();
    const plan = planAppend([all[0]!, all[2]!], [all[1]!]);
    expect(plan.write.map((event) => event.seq)).toEqual([2]);
  });
});

describe("appendEventStream", () => {
  function sink() {
    const lines: string[] = [];
    let size = 0;
    return {
      sink: {
        append(line: string) {
          lines.push(line);
          size += line.length;
        },
        size: () => size,
      },
      lines,
    };
  }

  it("每一帧都以换行结束（崩溃只截断自己那一行）", () => {
    const { sink: s, lines } = sink();
    const stream = appendEventStream(s);
    const log = makeLog(2);
    for (const event of log.all()) stream.push(event);
    expect(lines).toHaveLength(2);
    expect(lines[0]!.endsWith("\n")).toBe(true);
    expect(lines[1]!.endsWith("\n")).toBe(true);
    expect(readJournal(lines.join("")).events).toHaveLength(2);
  });

  it("已有内容（可能是崩溃的半行）时，先补换行再写", () => {
    const { sink: s, lines } = sink();
    s.append('{"seq":1,"type":"assistant/del');
    const stream = appendEventStream(s, {});
    stream.push(makeLog(1).all()[0]!);
    expect(lines[1]!.startsWith("\n")).toBe(true);
    const read = readJournal(lines.join(""));
    expect(read.events).toHaveLength(1);
    expect(read.corrupt).toHaveLength(1);
    // 半行必须仍然只是「一行坏行」：新帧不能粘上去变成合法帧（那会伪造出一个 seq）。
    expect(read.events[0]?.seq).toBe(1);
  });

  it("重复 push 同一帧只写一次，并在统计里记账", () => {
    const { sink: s } = sink();
    const log = makeLog(1);
    const stream = appendEventStream(s);
    stream.push(log.all()[0]!);
    stream.push(log.all()[0]!);
    expect(stream.stats()).toEqual({ written: 1, skipped: 1, conflicts: 0 });
  });

  it("existing 里已有的帧不会被重写（重启后继续追加）", () => {
    const log = makeLog(2);
    const { sink: s, lines } = sink();
    const stream = appendEventStream(s, { existing: log.all().slice(0, 1) });
    for (const event of log.all()) stream.push(event);
    expect(lines).toHaveLength(1);
    expect(readJournal(lines.join("")).events.map((event) => event.seq)).toEqual([2]);
  });

  it("写入失败（append 返回 false）不记账为已写，之后重试仍会写入", () => {
    let fail = true;
    const lines: string[] = [];
    const stream = appendEventStream({
      append(line) {
        if (fail) {
          fail = false;
          return false;
        }
        lines.push(line);
        return true;
      },
    });
    const event = makeLog(1).all()[0]!;
    stream.push(event);
    expect(stream.stats()).toEqual({ written: 0, skipped: 0, conflicts: 0 });
    stream.push(event);
    expect(stream.stats()).toEqual({ written: 1, skipped: 0, conflicts: 0 });
    expect(readJournal(lines.join("")).events).toHaveLength(1);
  });
});
