/**
 * 定时任务：下次触发计算 + 存储语义。
 *
 * 手机上"定时"尤其重要：早上汇总、晚上整理，都发生在人不在看屏幕的时候。
 * 时间一律按本机本地时间解释（与 PC 契约一致），避免 DST/时区迁移后漂移。
 */
import { describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { ScheduleStore, nextRunAt } from "../../packages/mobile-host/src/scheduleStore.ts";

/** 固定一个"本地时间"的时间戳，便于断言。 */
function at(year: number, month: number, day: number, hour: number, minute = 0): number {
  return new Date(year, month - 1, day, hour, minute, 0, 0).getTime();
}

describe("下次触发计算", () => {
  it("每天：今天还没到就今天，过了就到明天", () => {
    const base = at(2026, 12, 10, 8, 0);
    expect(nextRunAt({ frequency: "daily", time: "09:00" }, base)).toBe(at(2026, 12, 10, 9, 0));
    expect(nextRunAt({ frequency: "daily", time: "07:00" }, base)).toBe(at(2026, 12, 11, 7, 0));
  });

  it("工作日：跨过周末", () => {
    // 2026-12-11 是周五，08:00 之后下一个工作日应是周一 12-14
    const friday = at(2026, 12, 11, 8, 0);
    expect(nextRunAt({ frequency: "weekdays", time: "07:00" }, friday)).toBe(at(2026, 12, 14, 7, 0));
  });

  it("每周：按 ISO 周一…周日（7=周日）", () => {
    const wednesday = at(2026, 12, 9, 12, 0);
    // 选周日(7) → 2026-12-13
    expect(nextRunAt({ frequency: "weekly", time: "10:00", weekdays: [7] }, wednesday)).toBe(at(2026, 12, 13, 10, 0));
  });

  it("一次：过期就返回 undefined（不再触发）", () => {
    expect(nextRunAt({ frequency: "once", time: "09:00", date: "2026-12-10" }, at(2026, 12, 10, 10, 0))).toBeUndefined();
    expect(nextRunAt({ frequency: "once", time: "11:00", date: "2026-12-10" }, at(2026, 12, 10, 10, 0))).toBe(at(2026, 12, 10, 11, 0));
  });
});

describe("定时任务存储", () => {
  const temp = () => fs.mkdtempSync(path.join(os.tmpdir(), "ls-sched-"));

  it("保存后重开仍在，并算好 nextRunAt", () => {
    const dir = temp();
    const store = new ScheduleStore(dir);
    const saved = store.save({ title: "每日简报", prompt: "汇总今天", frequency: "daily", time: "09:00" });
    expect(saved.ok).toBe(true);
    expect(saved.task?.nextRunAt).toBeGreaterThan(Date.now());
    const reopened = new ScheduleStore(dir).list();
    expect(reopened).toHaveLength(1);
    expect(reopened[0]?.title).toBe("每日简报");
  });

  it("校验拦住明显错误（时间格式/空名称/单次缺日期）", () => {
    const store = new ScheduleStore(temp());
    expect(store.save({ title: "", prompt: "x", time: "09:00" }).ok).toBe(false);
    expect(store.save({ title: "t", prompt: "", time: "09:00" }).ok).toBe(false);
    expect(store.save({ title: "t", prompt: "p", time: "9:00" }).ok).toBe(false);
    expect(store.save({ title: "t", prompt: "p", time: "09:00", frequency: "once" }).ok).toBe(false);
    expect(store.save({ title: "t", prompt: "p", time: "09:00", frequency: "weekly", weekdays: [] }).ok).toBe(false);
  });

  it("记录运行后重算下次并累计次数", () => {
    const dir = temp();
    const store = new ScheduleStore(dir);
    const saved = store.save({ title: "t", prompt: "p", frequency: "daily", time: "09:00" });
    const id = saved.task?.id as string;
    store.recordRun(
      { id: "run-1", taskId: id, taskTitle: "t", startedAt: Date.now(), status: "running" },
      { status: "ok", summary: "完成", sessionId: "sess-x" },
    );
    const task = store.get(id);
    expect(task?.lastStatus).toBe("ok");
    expect(task?.runCount).toBe(1);
    expect(task?.lastSessionId).toBe("sess-x");
  });

  it("停用的任务不会被 due 选中", () => {
    const store = new ScheduleStore(temp());
    const saved = store.save({ title: "t", prompt: "p", frequency: "daily", time: "09:00", enabled: false });
    expect(store.due(Date.now() + 86_400_000)).toHaveLength(0);
    expect(saved.task?.enabled).toBe(false);
  });
});
