/**
 * 定时任务页：对齐 PC 的 SchedulesSection（裁剪到手机可用的一套）。
 *
 * 手机上为什么值得有：真正需要"定时"的场景恰恰是手机——早上 8 点汇总今天要看的
 * 邮件/日程、每晚 11 点整理今天改过的文件。宿主进程在后台跑，不依赖界面开着。
 */
import { useCallback, useEffect, useState } from "react";
import { Icon } from "../icons/index.js";
import type { ScheduleFrequency, ScheduleTask, SchedulesApi } from "../api/schedulesApi.js";

export interface SchedulesPageProps {
  api: SchedulesApi;
  onNotice?: (text: string) => void;
  onOpenSession?: (sessionId: string) => void;
}

const FREQUENCIES: { value: ScheduleFrequency; label: string }[] = [
  { value: "daily", label: "每天" },
  { value: "weekdays", label: "工作日" },
  { value: "weekly", label: "每周" },
  { value: "once", label: "一次" },
];

const WEEKDAY_LABELS = ["一", "二", "三", "四", "五", "六", "日"];

interface Draft {
  id: string;
  title: string;
  prompt: string;
  frequency: ScheduleFrequency;
  time: string;
  date: string;
  weekdays: number[];
  enabled: boolean;
}

function emptyDraft(): Draft {
  return { id: "", title: "", prompt: "", frequency: "daily", time: "09:00", date: "", weekdays: [1, 2, 3, 4, 5], enabled: true };
}

function draftOf(task: ScheduleTask): Draft {
  return {
    id: task.id,
    title: task.title,
    prompt: task.prompt,
    frequency: task.frequency,
    time: task.time,
    date: task.date ?? "",
    weekdays: task.weekdays ?? [1, 2, 3, 4, 5],
    enabled: task.enabled,
  };
}

function whenText(task: ScheduleTask): string {
  if (task.frequency === "once") return "一次 · " + (task.date ?? "") + " " + task.time;
  if (task.frequency === "daily") return "每天 " + task.time;
  if (task.frequency === "weekdays") return "工作日 " + task.time;
  const days = (task.weekdays ?? []).map((day) => "周" + (WEEKDAY_LABELS[day - 1] ?? "?")).join("、");
  return "每周 " + days + " " + task.time;
}

export function SchedulesPage(props: SchedulesPageProps) {
  const [tasks, setTasks] = useState<ScheduleTask[]>([]);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    try {
      setTasks(await props.api.list());
    } catch (err) {
      setError(err instanceof Error ? err.message : "读取任务失败");
    }
  }, [props.api]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const save = useCallback(async () => {
    if (!draft) return;
    setBusy(true);
    setError(null);
    try {
      const result = await props.api.save({
        ...(draft.id ? { id: draft.id } : {}),
        title: draft.title.trim(),
        prompt: draft.prompt.trim(),
        frequency: draft.frequency,
        time: draft.time,
        ...(draft.frequency === "once" && draft.date ? { date: draft.date } : {}),
        ...(draft.frequency === "weekly" ? { weekdays: draft.weekdays } : {}),
        enabled: draft.enabled,
      });
      if (!result.ok) {
        setError(result.error ?? "保存失败");
        return;
      }
      setDraft(null);
      await refresh();
      props.onNotice?.("已保存");
    } finally {
      setBusy(false);
    }
  }, [draft, props, refresh]);

  if (draft) {
    return (
      <div className="schedules-page">
        <label className="settings-field">
          <span className="settings-label">任务名称</span>
          <input
            className="settings-input"
            value={draft.title}
            placeholder="例如：每日简报"
            onChange={(event) => setDraft({ ...draft, title: event.target.value })}
          />
        </label>
        <label className="settings-field">
          <span className="settings-label">任务内容（到点后发给模型）</span>
          <textarea
            className="settings-input"
            rows={4}
            value={draft.prompt}
            placeholder="例如：汇总今天我改过的文件，并列出明天要跟进的三件事"
            onChange={(event) => setDraft({ ...draft, prompt: event.target.value })}
          />
        </label>
        <div className="settings-field">
          <span className="settings-label">频率</span>
          <div className="schedules-chips">
            {FREQUENCIES.map((item) => (
              <button
                key={item.value}
                type="button"
                className={"chip" + (draft.frequency === item.value ? " is-on" : "")}
                onClick={() => setDraft({ ...draft, frequency: item.value })}
              >
                {item.label}
              </button>
            ))}
          </div>
        </div>
        {draft.frequency === "weekly" ? (
          <div className="settings-field">
            <span className="settings-label">星期</span>
            <div className="schedules-chips">
              {WEEKDAY_LABELS.map((label, index) => {
                const day = index + 1;
                const on = draft.weekdays.includes(day);
                return (
                  <button
                    key={day}
                    type="button"
                    className={"chip" + (on ? " is-on" : "")}
                    onClick={() =>
                      setDraft({
                        ...draft,
                        weekdays: on ? draft.weekdays.filter((value) => value !== day) : [...draft.weekdays, day].sort(),
                      })
                    }
                  >
                    {label}
                  </button>
                );
              })}
            </div>
          </div>
        ) : null}
        {draft.frequency === "once" ? (
          <label className="settings-field">
            <span className="settings-label">日期（YYYY-MM-DD）</span>
            <input
              className="settings-input"
              value={draft.date}
              placeholder="2026-12-31"
              onChange={(event) => setDraft({ ...draft, date: event.target.value })}
            />
          </label>
        ) : null}
        <label className="settings-field">
          <span className="settings-label">时间（HH:mm，本机时间）</span>
          <input
            className="settings-input"
            value={draft.time}
            placeholder="09:00"
            onChange={(event) => setDraft({ ...draft, time: event.target.value })}
          />
        </label>
        {error ? <div className="settings-error">{error}</div> : null}
        <div className="schedules-actions">
          <button type="button" className="btn" onClick={() => setDraft(null)} disabled={busy}>
            取消
          </button>
          <button type="button" className="btn btn-primary" onClick={() => void save()} disabled={busy}>
            {busy ? "保存中…" : "保存"}
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="schedules-page">
      <div className="settings-muted">
        到点后宿主会在**新会话**里跑一轮，不打扰当前对话。手机息屏也在跑；错过窗口会在 2 小时内补跑一次。
      </div>
      <button type="button" className="btn btn-primary schedules-add" onClick={() => setDraft(emptyDraft())}>
        <Icon name="plus" /> 新建任务
      </button>
      {error ? <div className="settings-error">{error}</div> : null}
      {tasks.length === 0 ? (
        <div className="settings-muted">还没有定时任务。</div>
      ) : (
        <ul className="schedules-list">
          {tasks.map((task) => (
            <li key={task.id} className="schedules-item">
              <div className="schedules-item-main">
                <div className="schedules-item-title">
                  {task.enabled ? null : <span className="schedules-off">已停用</span>}
                  {task.title}
                </div>
                <div className="settings-muted">
                  {whenText(task)}
                  {task.nextRunAt ? " · 下次 " + new Date(task.nextRunAt).toLocaleString() : ""}
                </div>
                {task.lastStatus ? (
                  <div className="settings-muted">
                    上次：{task.lastStatus}
                    {task.lastSummary ? " · " + task.lastSummary.slice(0, 60) : ""}
                  </div>
                ) : null}
              </div>
              <div className="schedules-item-actions">
                {task.lastSessionId && props.onOpenSession ? (
                  <button type="button" className="chip" onClick={() => props.onOpenSession?.(task.lastSessionId as string)}>
                    打开结果
                  </button>
                ) : null}
                <button
                  type="button"
                  className="chip"
                  onClick={async () => {
                    const result = await props.api.runNow(task.id);
                    if (!result.accepted) setError(result.error ?? "启动失败");
                    else await refresh();
                  }}
                >
                  立即运行
                </button>
                <button type="button" className="chip" onClick={() => setDraft(draftOf(task))}>
                  编辑
                </button>
                <button
                  type="button"
                  className="chip chip-danger"
                  onClick={async () => {
                    await props.api.remove(task.id);
                    await refresh();
                  }}
                >
                  删除
                </button>
              </div>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
