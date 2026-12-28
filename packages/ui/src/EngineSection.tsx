/**
 * 设置 · 引擎：Loopsoar 核心现状 + 小芽现状（合并成一页）。
 *
 * ## 为什么合成一页
 *
 * 用户要的是"一起看"：她学到什么，与机器此刻能不能跑，本来就是同一件事的两面。
 * 分成两节要来回切，而切的时候两边的数字已经差了几秒——诊断最忌"不同时刻的快照"。
 *
 * ## 为什么全部只读
 *
 * 面板一旦能"顺手修一下"，数字就不再可信（修坏了说不清是引擎的问题还是面板的问题）。
 * 这里只把事实摊开；按钮只做跳转，不在这里改配置。
 *
 * ## 组件复用
 *
 * 一律用 settingsUi 的 Field / Toggle / Btn 与 S 里的样式键：
 * 自带品牌色、圆角、暗色对比与键盘可达；手写内联样式在前一轮出过"按钮风格异常"。
 */
import * as React from "react";
import { Btn, S, Toggle, useSettingsSectionActive } from "./settingsUi.js";
import type { SoulStateView } from "./SoulSection.js";
import type { Preferences } from "./types.js";

export interface EngineStatusRow {
  key: string;
  group: string;
  label: string;
  value: string;
  hint?: string;
  level: "ok" | "warn" | "bad";
}

export interface SoulOverview {
  rules: number;
  insight: number | null;
  doubts: number;
  pending: number;
  divergences: number;
  corrupt: number;
  gapBacklog: number;
  backlogs: { rules: number; memory: number; skills: number };
}

export interface EngineStatusView {
  ok: true;
  rows: EngineStatusRow[];
  groups: { group: string; rows: EngineStatusRow[] }[];
  warn: number;
  bad: number;
  soul: SoulOverview;
}

export interface EngineApi {
  engine: { status(): Promise<EngineStatusView> };
  /** 成长账明细（规则历史 / 反预测 / 分歧）。 */
  soul: { state(payload?: { limit?: number }): Promise<SoulStateView> };
  settings: {
    getPreferences(): Promise<{ preferences: Preferences }>;
    setPreferences(payload: Preferences): Promise<{ preferences: Preferences }>;
  };
}

/** 可跳转的目标分节（小芽已并入本页，不再跳）。 */
export type EngineJumpId = "memory" | "rules" | "loop" | "providers";

/** 等级色：bad 红、warn 黄、ok 用正文色（不喧宾夺主）。 */
function levelStyle(level: EngineStatusRow["level"]): React.CSSProperties {
  if (level === "bad") return { color: "#e5646b" };
  if (level === "warn") return { color: "#d9a441" };
  return {};
}

export function EngineSection({ api, onOpenSection }: {
  api: EngineApi;
  onOpenSection?: (id: EngineJumpId) => void;
}): React.JSX.Element {
  const active = useSettingsSectionActive();
  const [view, setView] = React.useState<EngineStatusView | null>(null);
  const [prefs, setPrefs] = React.useState<Preferences | null>(null);
  const [error, setError] = React.useState("");
  const [at, setAt] = React.useState(0);

  const refresh = React.useCallback((): void => {
    void api.engine
      .status()
      .then((next) => {
        setView(next);
        setAt(Date.now());
        setError("");
      })
      .catch((err: unknown) => setError(err instanceof Error ? err.message : String(err)));
  }, [api]);

  React.useEffect(() => {
    if (!active) return;
    refresh();
    void api.settings
      .getPreferences()
      .then((res) => setPrefs(res.preferences))
      .catch(() => setPrefs(null));
    // 每 5 秒自刷新：引擎状态是"活的"，看一次就定格的数字容易误导。
    const timer = setInterval(refresh, 5_000);
    return () => clearInterval(timer);
  }, [active, api, refresh]);

  /** 开关是"能力开关"：关掉后她不再收窄工具面、也不再提建议。保存失败要退回。 */
  const toggleSoul = (next: boolean): void => {
    if (!prefs) return;
    const optimistic = { ...prefs, soulEnabled: next };
    setPrefs(optimistic);
    void api.settings
      .setPreferences(optimistic)
      .then((res) => setPrefs(res.preferences))
      .catch(() => setPrefs(prefs));
  };

  if (error) return <div style={S.muted}>引擎状态读取失败：{error}</div>;
  if (!view) return <div style={S.muted}>读取中…</div>;

  const soul = view.soul;
  const statusText =
    view.bad > 0 ? view.bad + " 项异常" : view.warn > 0 ? view.warn + " 项需留意" : "一切正常";

  return (
    <div>
      <div style={S.box}>
        <div style={S.boxTitle}>
          小芽
          <span style={{ ...S.note, marginLeft: 8 }}>她掌握本轮的可用工具面；只给建议，不替你做事</span>
        </div>
        <div style={S.field}>
          <div style={S.fieldLabel}>
            <span>启用小芽</span>
            <span style={S.fieldHint}>
              关掉后她不再收窄可用工具、不再提建议；成长账只读，不会被清空。
            </span>
          </div>
          <div style={S.fieldCtl}>
            {prefs === null ? null : (
              <Toggle v={prefs.soulEnabled !== false} on={toggleSoul} title="启用小芽" testId="soul-enabled" />
            )}
          </div>
        </div>
        <div style={S.note}>
          学到的：规则 {soul.rules} 条，反预测 {soul.doubts} 次
          {soul.insight === null
            ? "（样本不足，暂不计命中率）"
            : "，命中率 " + Math.round(soul.insight * 100) + "%"}
          ，待验证 {soul.pending} 条，跨数据集分歧 {soul.divergences} 条
          {soul.corrupt > 0 ? "，账本损坏 " + soul.corrupt + " 条" : ""}。
        </div>
        <div style={S.note}>
          欠着 {soul.gapBacklog} 个没查清的问题；积压：规则候选 {soul.backlogs.rules}、 疑似重复记忆{" "}
          {soul.backlogs.memory}、技能草稿 {soul.backlogs.skills}。
        </div>
        <div style={S.btns}>
          {onOpenSection ? (
            <>
              <Btn label="记忆" small onClick={() => onOpenSection("memory")} />
              <Btn label="规则" small onClick={() => onOpenSection("rules")} />
            </>
          ) : null}
        </div>
      </div>

      <div style={S.box}>
        <div style={S.boxTitle}>
          Loopsoar 核心
          <span style={{ ...S.note, marginLeft: 8 }}>
            {statusText}
            {at > 0 ? " · 更新于 " + new Date(at).toLocaleTimeString() : ""}
          </span>
        </div>
        {view.groups.map((group) => (
          <div key={group.group} style={{ marginTop: 10 }}>
            <div style={{ ...S.note, opacity: 0.8, marginBottom: 4 }}>{group.group}</div>
            {group.rows.map((row) => (
              <div
                key={row.key}
                style={{ ...S.rowBetween, padding: "5px 0", borderTop: "1px solid rgba(255,255,255,0.06)" }}
              >
                {/* 有说明的行用虚线下划线暗示"可以悬停"，而不是挂一个问号：
                    一行一个问号会变成噪音，用户第一反应是"这页坏了"。 */}
                <span
                  style={{ ...S.note, ...(row.hint ? { borderBottom: "1px dotted rgba(255,255,255,0.3)" } : {}) }}
                  title={row.hint ?? ""}
                >
                  {row.label}
                </span>
                <span
                  style={{ fontSize: 13, fontVariantNumeric: "tabular-nums", ...levelStyle(row.level) }}
                  title={row.hint ?? ""}
                >
                  {row.value}
                </span>
              </div>
            ))}
          </div>
        ))}
        <div style={S.btns}>
          <Btn label="重新采样" small onClick={refresh} />
          {onOpenSection ? <Btn label="供应商" small onClick={() => onOpenSection("providers")} /> : null}
          {onOpenSection ? <Btn label="Loop" small onClick={() => onOpenSection("loop")} /> : null}
        </div>
      </div>

      <SoulDetail api={api} />
    </div>
  );
}

/**
 * 成长账明细（原来独立的「小芽」页，现在并到引擎页下半部分）。
 *
 * 只读：账本只能由验证过程写入。手工编辑会让「学到的东西」说不清是算出来的还是改出来的。
 */
function SoulDetail({ api }: { api: EngineApi }): React.JSX.Element {
  const [view, setView] = React.useState<SoulStateView | null>(null);
  const [error, setError] = React.useState("");

  React.useEffect(() => {
    void api.soul
      .state({ limit: 30 })
      .then((next) => setView(next))
      .catch((err: unknown) => setError(err instanceof Error ? err.message : String(err)));
  }, [api]);

  if (error) return <div style={S.muted}>{error}</div>;
  if (!view) return <div style={S.muted}>读取成长账…</div>;
  if (!view.ok) return <div style={S.muted}>{view.reason ?? "成长账不可用"}</div>;

  return (
    <div style={S.box}>
      <div style={S.boxTitle}>她学到的东西</div>
      <div style={S.note}>
        {view.insight === null
          ? "质疑命中率：尚无足够样本（已结算 " +
            view.doubtCount +
            " 次，至少 2 次才计分）——不够就不给分，不拿运气当灵性。"
          : "质疑命中率 " + Math.round(view.insight * 100) + "%（" + view.doubtCount + " 次反预测）"}
      </div>
      {view.rules.length > 0 ? (
        <div style={{ marginTop: 8 }}>
          <div style={{ ...S.note, opacity: 0.8 }}>规则账（按验证次数）</div>
          {view.rules.slice(0, 8).map((rule) => (
            <div key={rule.expr} style={{ ...S.rowBetween, padding: "4px 0" }}>
              <span style={{ fontSize: 12 }}>{rule.expr}</span>
              <span style={{ ...S.note, fontVariantNumeric: "tabular-nums" }}>
                {rule.verified}/{rule.trials} 通过 · 置信 {Math.round(rule.confidence * 100)}%
              </span>
            </div>
          ))}
        </div>
      ) : (
        <div style={S.note}>还没有验过的规则。让她在数据上用 praxis_check 验一次，这里就会出现。</div>
      )}
      {view.divergences.length > 0 ? (
        <div style={{ marginTop: 8 }}>
          <div style={{ ...S.note, opacity: 0.8 }}>跨数据集分歧（规则不普适）</div>
          {view.divergences.slice(0, 4).map((item) => (
            <div key={item.rule} style={S.note}>
              「{item.rule}」在 {item.verifiedOn.join("、")} 上成立，在 {item.refutedOn.join("、")} 上被反驳。
            </div>
          ))}
        </div>
      ) : null}
      {view.pending.length > 0 ? (
        <div style={{ marginTop: 8 }}>
          <div style={{ ...S.note, opacity: 0.8 }}>待验证的反预测</div>
          {view.pending.slice(0, 4).map((item) => (
            <div key={item.rule + item.counterRule} style={S.note}>
              「{item.rule}」的反面：{item.counterRule}（预期{item.expectCounter ? "成立" : "不成立"}）
            </div>
          ))}
        </div>
      ) : null}
      {view.corrupt.length > 0 ? (
        <div style={S.note}>
          成长账有 {view.corrupt.length} 条损坏已跳过：
          {view.corrupt.slice(0, 2).map((item) => item.reason).join("；")}
        </div>
      ) : null}
    </div>
  );
}
