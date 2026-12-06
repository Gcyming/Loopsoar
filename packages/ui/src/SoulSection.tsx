/**
 * 设置 · 小芽：她学到了什么（只读）。
 *
 * 为什么要有这块界面：
 *   成长账（规则历史 / 待验证反预测 / 跨数据集分歧）一直落在
 *   <dataDir>/soul-practice.json 里，但用户只能"问她"才知道里面有什么 ——
 *   那等于把"她学到了什么"变成黑箱。器魂的判断必须是可见的，成长也一样。
 *
 * 只读是刻意的：账本只能由验证过程写入。手工编辑会让
 * "她学到的东西"失去可追溯性（说不清是算出来的还是改出来的）。
 */
import * as React from "react";
import { S } from "./settingsUi.js";
import type { Preferences } from "./types.js";

export interface SoulRuleView {
  expr: string;
  trials: number;
  verified: number;
  refuted: number;
  confidence: number;
  lastVerdict: string;
}

export interface SoulStateView {
  ok: boolean;
  insight: number | null;
  doubtCount: number;
  rules: SoulRuleView[];
  pending: { rule: string; counterRule: string; expectCounter: boolean; target: string; at: number }[];
  divergences: { rule: string; verifiedOn: string[]; refutedOn: string[] }[];
  recentDoubts: { rule: string; counterRule: string; predicted: boolean; actual: boolean; hit: boolean; at: number }[];
  corrupt: { index: number; reason: string }[];
  reason?: string;
}

export interface SoulApi {
  soul: { state(payload?: { limit?: number }): Promise<SoulStateView> };
  settings: {
    getPreferences(): Promise<{ preferences: Preferences }>;
    // 走全量偏好（契约只收整份）：这里只改其中一项，其余原样带上。
    setPreferences(payload: Preferences): Promise<{ preferences: Preferences }>;
  };
}

/** 置信度条：一眼看出"这条规则她有多信"。 */
function ConfidenceBar({ value }: { value: number }): React.JSX.Element {
  const pct = Math.max(0, Math.min(100, Math.round(value * 100)));
  return (
    <span title={"置信度 " + pct + "%"} style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
      <span style={{ width: 60, height: 4, borderRadius: 2, background: "rgba(255,255,255,0.12)" }}>
        <span style={{ display: "block", width: pct + "%", height: 4, borderRadius: 2, background: "rgba(255,255,255,0.5)" }} />
      </span>
      <span style={S.note}>{pct}%</span>
    </span>
  );
}

export function SoulSection({ api }: { api: SoulApi }): React.JSX.Element {
  const [view, setView] = React.useState<SoulStateView | null>(null);
  const [error, setError] = React.useState("");
  const [prefs, setPrefs] = React.useState<Preferences | null>(null);

  React.useEffect(() => {
    void api.soul
      .state({ limit: 50 })
      .then((next) => setView(next))
      .catch((err: unknown) => setError(err instanceof Error ? err.message : String(err)));
    void api.settings
      .getPreferences()
      .then((res) => setPrefs(res.preferences))
      .catch(() => setPrefs(null));
  }, [api]);

  /** 开关是"能力开关"，不是"界面开关"：关掉后她不再收窄工具面，也不再提建议。 */
  const toggle = (next: boolean): void => {
    if (!prefs) return;
    const optimistic = { ...prefs, soulEnabled: next };
    setPrefs(optimistic);
    void api.settings
      .setPreferences(optimistic)
      .then((res) => setPrefs(res.preferences))
      // 保存失败就退回原值：不能让界面显示"已关闭"而实际还开着。
      .catch(() => setPrefs(prefs));
  };

  if (error) return <div style={S.muted}>{error}</div>;
  if (!view) return <div style={S.muted}>读取中…</div>;
  if (!view.ok) return <div style={S.muted}>{view.reason ?? "成长账不可用"}</div>;

  return (
    <div>
      <div style={S.box}>
        <div style={S.boxTitle}>小芽总开关</div>
        <div style={S.note}>
          关掉后她不再收窄本轮的可用工具、也不再提建议；成长账只读，不会被清空。
        </div>
        {prefs === null ? null : (
          <label style={{ display: "flex", alignItems: "center", gap: 8, marginTop: 8 }}>
            <input
              type="checkbox"
              checked={prefs.soulEnabled !== false}
              onChange={(event) => toggle(event.target.checked)}
            />
            <span>
              {prefs.soulEnabled !== false
                ? "已开启（她可以收窄工具面与提建议）"
                : "已关闭（她只看不做）"}
            </span>
          </label>
        )}
      </div>

      <div style={S.box}>
        <div style={S.boxTitle}>她学到的东西</div>
        <div style={S.note}>
          {view.insight === null
            ? "质疑命中率：尚无足够样本（已结算 " + view.doubtCount + " 次，至少 2 次才计分）——不够就不给分，不拿运气当灵性。"
            : "质疑命中率 " + Math.round(view.insight * 100) + "%（" + view.doubtCount + " 次反预测）"}
        </div>
        {view.corrupt.length > 0 ? (
          <div style={S.note}>成长账有 {view.corrupt.length} 条损坏已跳过：{view.corrupt.slice(0, 2).map((c) => c.reason).join("；")}</div>
        ) : null}
      </div>

      <div style={S.box}>
        <div style={S.boxTitle}>规则账（按验证次数）</div>
        {view.rules.length === 0 ? (
          <div style={S.note}>还没有验过的规则。让她在数据上用 praxis_check 验一次，这里就会出现。</div>
        ) : (
          <div style={{ display: "grid", gap: 6 }}>
            {view.rules.map((rule) => (
              <div key={rule.expr} style={{ display: "flex", gap: 10, alignItems: "center", flexWrap: "wrap" }}>
                <code style={S.code}>{rule.expr}</code>
                <span style={S.note}>验过 {rule.trials} 次 · 成立 {rule.verified} / 反驳 {rule.refuted}</span>
                <ConfidenceBar value={rule.confidence} />
              </div>
            ))}
          </div>
        )}
      </div>

      <div style={S.box}>
        <div style={S.boxTitle}>跨数据集分歧（规则不普适）</div>
        {view.divergences.length === 0 ? (
          <div style={S.note}>暂时没有。同一规则在不同数据上结论相反时会出现在这里——那是「不普适」，不是数据错了。</div>
        ) : (
          view.divergences.map((item) => (
            <div key={item.rule} style={S.note}>
              <code style={S.code}>{item.rule}</code>：在 {item.verifiedOn.join("、")} 上成立，在 {item.refutedOn.join("、")} 上被反驳
            </div>
          ))
        )}
      </div>

      <div style={S.box}>
        <div style={S.boxTitle}>待验证的反预测</div>
        {view.pending.length === 0 ? (
          <div style={S.note}>没有挂起的质疑。</div>
        ) : (
          view.pending.map((item) => (
            <div key={item.rule + "::" + item.counterRule} style={S.note}>
              她认为「{item.rule}」被反驳是数据的问题，预测 <code style={S.code}>{item.counterRule}</code>{" "}
              {item.expectCounter ? "成立" : "不成立"}（下次在同 target「{item.target}」上自动结算）
            </div>
          ))
        )}
      </div>

      {view.recentDoubts.length > 0 ? (
        <div style={S.box}>
          <div style={S.boxTitle}>最近的质疑结果</div>
          {view.recentDoubts.map((item, index) => (
            <div key={item.counterRule + "-" + index} style={S.note}>
              {item.counterRule}：预测 {item.predicted ? "成立" : "不成立"}，实际 {item.actual ? "成立" : "不成立"} →{" "}
              {item.hit ? "命中" : "落空"}
            </div>
          ))}
        </div>
      ) : null}

      <div style={S.note}>这份账本只能由验证过程写入，不能手工编辑——否则"学到的东西"就说不清是算出来的还是改出来的。</div>
    </div>
  );
}
