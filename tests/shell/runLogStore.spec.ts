/**
 * 运行日志落盘（壳层适配）：按会话分文件、崩溃半行可读、去重、删除清理。
 *
 * 这里验的是「日志真的落到了磁盘，并且坏了也能读回来」——
 * 内核侧格式由 tests/core/journal.spec.ts 覆盖，这一层只管路径、句柄与错误隔离。
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { RunLogStore } from "../../packages/shell/src/main/runLogStore.ts";
import { EventLog } from "../../packages/core/src/engine/events.ts";

let dir: string;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "loopsoar-runlog-"));
});
afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true });
});

function makeLog(sessionId = "s1", count = 3) {
  const log = new EventLog({ now: () => 1000 });
  for (let i = 0; i < count; i++) log.append("assistant/delta", sessionId, { text: `t${i}` });
  return log;
}

describe("RunLogStore", () => {
  it("attach 后事件实时落盘，read 能原样读回", () => {
    const store = new RunLogStore(dir);
    const log = makeLog();
    const off = store.attach({ log });
    // attach 从 lastSeq 之后开始订阅：这里新增 3 帧，应被实时写入。
    for (let i = 0; i < 3; i++) log.append("assistant/delta", "s1", { text: "late" });
    off();
    const read = store.read("s1");
    expect(read.events).toHaveLength(3);
    expect(read.events[0]?.data).toEqual({ text: "late" });
    expect(read.gaps).toEqual([]);
    expect(read.corrupt).toEqual([]);
  });

  it("写同一个事件两次只留一行（重启后继续追加不重复）", () => {
    const store = new RunLogStore(dir);
    const log = makeLog("s2", 1);
    const stream = store.stream("s2");
    stream.push(log.all()[0]!);
    stream.push(log.all()[0]!);
    expect(store.read("s2").events).toHaveLength(1);
  });

  it("reconcile：磁盘已有帧不重写，缺的补上", () => {
    const store = new RunLogStore(dir);
    const log = makeLog("s3", 3);
    store.stream("s3").push(log.all()[0]!);
    const result = store.reconcile("s3", log.all());
    expect(result.written).toBe(2);
    expect(result.skipped).toBe(1);
    expect(store.statsSnapshot().written).toBe(3);
    expect(store.read("s3").events.map((event) => event.seq)).toEqual([1, 2, 3]);
  });

  it("跨会话全局 seq 的稀疏分文件：读取不把其它会话的序号误报为缺口", () => {
    const store = new RunLogStore(dir);
    const log = new EventLog({ now: () => 1000 });
    log.append("assistant/delta", "s1", { text: "a1" });
    log.append("assistant/delta", "s2", { text: "b1" });
    log.append("assistant/delta", "s1", { text: "a2" });
    for (const event of log.all()) store.stream(event.sessionId).push(event);
    const s1 = store.read("s1");
    expect(s1.events.map((event) => event.seq)).toEqual([1, 3]);
    expect(s1.gaps).toEqual([]);
    expect(store.read("s2").events.map((event) => event.seq)).toEqual([2]);
  });

  it("崩溃半行：读回时记为坏行，其余帧仍可用", () => {
    const store = new RunLogStore(dir);
    const log = makeLog("s4", 2);
    store.reconcile("s4", log.all());
    fs.appendFileSync(store.fileOf("s4"), '{"seq":3,"type":"assistant/del', "utf8");
    const read = store.read("s4");
    expect(read.events).toHaveLength(2);
    expect(read.corrupt).toHaveLength(1);
  });

  it("会话 id 被净化（不会写出数据目录之外）", () => {
    const store = new RunLogStore(dir);
    const file = store.fileOf("../../evil");
    expect(path.dirname(file)).toBe(path.join(dir, "runs"));
  });

  it("drop 删文件并清缓存；重开同名会话不继承旧日志", () => {
    const store = new RunLogStore(dir);
    store.reconcile("s5", makeLog("s5", 2).all());
    expect(fs.existsSync(store.fileOf("s5"))).toBe(true);
    expect(store.drop("s5")).toBe(true);
    expect(fs.existsSync(store.fileOf("s5"))).toBe(false);
    expect(store.read("s5").events).toHaveLength(0);
  });

  it("不存在的会话返回空日志（不抛错）", () => {
    const store = new RunLogStore(dir);
    expect(store.read("nope")).toEqual({ events: [], corrupt: [], lastSeq: 0, gaps: [] });
  });
});
