/**
 * 设置 · 智能体（内部定制 + 外部 CLI）。
 *
 * 为什么单独成一个分区组件：
 *   ① Settings.tsx 有 1393 行天花板守卫（只降不升），新功能必须自带文件；
 *   ② 「智能体」是一整套领域概念（身份/角色/提示词/工具面/loop 绑定/CLI 暴露），
 *      塞进通用页会让设置页变成第二个 God file。
 *
 * 定制能力（对标 Cursor / Claude Code 的 agent 配置）：
 *   · 身份：名称 + 角色（进系统提示的身份段）；
 *   · 角色提示词：systemPromptAppend 追加进稳定段（角色风格/输出格式/领域约束）；
 *   · 工具面：白名单（undefined=全部，[]=全禁，非空=仅名单内）；
 *   · Loop 绑定：指定这个 Agent 走哪条 Agent-Loop；
 *   · 轮数上限 + 采样温度；
 *   · 外部 CLI：是否暴露、默认工作区；
 *   · 内置 Agent 只读，复制成新 id 再改（与 Loop 同一套纪律）。
 */
import * as React from "react";
import { BRAND } from "./theme.js";
import { useT } from "./i18n.js";
import { S, Btn } from "./settingsUi.js";
import { ConnectedSelect } from "./ConnectedSelect.js";
import type { AgentProfileInput, AgentSummary, LoopInfo, LoopsoarAPI } from "./types.js";

export interface AgentSettingsSectionProps {
  api: LoopsoarAPI;
  onNotice?: (text: string) => void;
  onError?: (err: unknown) => void;
  /** 可用 loop 列表（绑定下拉用；缺省 = 不显示该字段）。 */
  loops?: LoopInfo[];
}

/** 连接方式选项：空值 = 用 Loopsoar 自己的模型服务。 */
const CLI_OPTIONS: { value: string; labelKey: string }[] = [
  { value: "", labelKey: "settings.agent.cliBuiltin" },
  { value: "claude", labelKey: "settings.agent.cliClaude" },
  { value: "codex", labelKey: "settings.agent.cliCodex" },
  { value: "opencode", labelKey: "settings.agent.cliOpencode" },
  { value: "hermes", labelKey: "settings.agent.cliHermes" },
  { value: "gemini", labelKey: "settings.agent.cliGemini" },
  { value: "custom", labelKey: "settings.agent.cliCustom" },
];

const ID_RE = /^[a-z0-9]+(-[a-z0-9]+)*$/;

/** 表单行/标签/代码块：settingsUi 的 S 里没有这几项，就地定义（避免污染通用样式表）。 */
const L: Record<string, React.CSSProperties> = {
  formRow: { display: "flex", alignItems: "center", gap: 10, padding: "5px 0" },
  formLabel: { width: 96, flexShrink: 0, fontSize: 12, color: BRAND.linenMuted },
  codeBlock: {
    fontFamily: "ui-monospace, Consolas, monospace",
    fontSize: 11,
    lineHeight: 1.6,
    whiteSpace: "pre-wrap",
    wordBreak: "break-all",
    background: BRAND.ink,
    border: `1px solid ${BRAND.border}`,
    borderRadius: 8,
    padding: 10,
    marginTop: 8,
    color: BRAND.linenMuted,
  },
};

function emptyProfile(): AgentProfileInput {
  return { id: "", name: "", role: "", description: "", systemPromptAppend: "" };
}

function toInput(agent: AgentSummary): AgentProfileInput {
  return {
    id: agent.id,
    name: agent.name,
    role: agent.role,
    ...(agent.description ? { description: agent.description } : {}),
    ...(agent.loopId ? { loopId: agent.loopId } : {}),
    ...(agent.systemPromptAppend ? { systemPromptAppend: agent.systemPromptAppend } : {}),
    ...(typeof agent.maxRounds === "number" ? { maxRounds: agent.maxRounds } : {}),
    ...(agent.workspaceRoot ? { workspaceRoot: agent.workspaceRoot } : {}),
    ...(typeof agent.cliExposed === "boolean" ? { cliExposed: agent.cliExposed } : {}),
  };
}

export default function AgentSettingsSection({ api, onNotice, onError, loops = [] }: AgentSettingsSectionProps): React.ReactElement {
  const tr = useT();
  const [agents, setAgents] = React.useState<AgentSummary[]>([]);
  const [defaultId, setDefaultId] = React.useState("");
  const [selected, setSelected] = React.useState<string | null>(null);
  const [draft, setDraft] = React.useState<AgentProfileInput | null>(null);
  const [busy, setBusy] = React.useState(false);
  const [localError, setLocalError] = React.useState("");
  const [cliInfo, setCliInfo] = React.useState<{ agentsDir: string; agents: { id: string; name: string }[] } | null>(null);

  const load = React.useCallback(async (): Promise<void> => {
    try {
      const result = await api.agents.list();
      setAgents(result.agents);
      setDefaultId(result.defaultId ?? "");
      const info = await api.agents.cliConfig().catch(() => null);
      if (info?.ok) setCliInfo({ agentsDir: info.agentsDir, agents: info.agents.map((a) => ({ id: a.id, name: a.name })) });
    } catch (err) {
      onError?.(err);
    }
  }, [api, onError]);

  React.useEffect(() => {
    void load();
    // 主进程在保存/删除后推送：设置页与其它窗口即时同步，不用手动刷新。
    const off = api.on("agents:updated", () => void load());
    return off;
  }, [api, load]);

  const selectAgent = (agent: AgentSummary): void => {
    setSelected(agent.id);
    setDraft(toInput(agent));
    setLocalError("");
  };

  const startNew = (): void => {
    setSelected(null);
    setDraft(emptyProfile());
    setLocalError("");
  };

  /** 内置 Agent 只读：复制成新 id 再改（与 Loop 的纪律一致）。 */
  const copyAsNew = (agent: AgentSummary): void => {
    const base = toInput(agent);
    setSelected(null);
    setDraft({ ...base, id: `${agent.id}-copy`, name: `${agent.name}（副本）` });
    setLocalError("");
  };

  const save = async (setAsDefault: boolean): Promise<void> => {
    if (!draft) return;
    if (!ID_RE.test(draft.id)) {
      setLocalError(tr("settings.agent.badId"));
      return;
    }
    if (!draft.name.trim() || !draft.role.trim()) {
      setLocalError(tr("settings.agent.badName"));
      return;
    }
    setBusy(true);
    setLocalError("");
    try {
      const result = await api.agents.save({ profile: draft, setDefault: setAsDefault });
      if (!result.ok) {
        setLocalError(result.error ?? tr("settings.agent.saveFailed"));
        return;
      }
      onNotice?.(tr("settings.agent.saved", { id: draft.id }));
      if (setAsDefault) setDefaultId(draft.id);
      setSelected(draft.id);
      await load();
    } catch (err) {
      onError?.(err);
    } finally {
      setBusy(false);
    }
  };

  const remove = async (agent: AgentSummary): Promise<void> => {
    if (!window.confirm(tr("settings.agent.confirmDelete", { id: agent.id }))) return;
    setBusy(true);
    try {
      const result = await api.agents.remove({ id: agent.id });
      if (!result.ok) setLocalError(result.error ?? tr("settings.agent.deleteFailed"));
      else {
        onNotice?.(tr("settings.agent.deleted", { id: agent.id }));
        if (selected === agent.id) {
          setSelected(null);
          setDraft(null);
        }
      }
      await load();
    } catch (err) {
      onError?.(err);
    } finally {
      setBusy(false);
    }
  };

  const setDefault = async (agent: AgentSummary): Promise<void> => {
    try {
      const result = await api.agents.setDefault({ id: agent.id });
      if (!result.ok) setLocalError(result.error ?? tr("settings.agent.saveFailed"));
      else setDefaultId(agent.id);
      await load();
    } catch (err) {
      onError?.(err);
    }
  };

  /**
   * 一键接入：**直接保存并设为默认**，不把用户丢进那张长表单。
   *
   * 之前这里只是「填好草稿」，用户还得滚到下面点保存 —— 对一个只想「能用起来」的人来说，
   * 那不是一键，是把表单摊开让他自己填。现在：探测到路径 → 建档案 → 设为默认 → 提示完成。
   *
   * id 冲突（用户之前手动建过同名档案）时自动加后缀，绝不覆盖用户自己的配置。
   */
  const connectCli = async (probe: { kind: string; label: string; path: string }): Promise<void> => {
    if (connecting) return;
    setConnecting(probe.kind);
    setLocalError("");
    try {
      const baseId = `${probe.kind}-cli`;
      const taken = new Set(agents.map((agent) => agent.id));
      let id = baseId;
      for (let i = 2; taken.has(id) && i < 20; i += 1) id = `${baseId}-${i}`;
      // 已有同 kind 的档案：不再新建，直接把它设为默认（避免重复条目）。
      const existing = agents.find((agent) => agent.cliKind === probe.kind);
      if (existing) {
        const result = await api.agents.setDefault({ id: existing.id });
        if (!result.ok) {
          setLocalError(result.error ?? tr("settings.agent.saveFailed"));
          return;
        }
        onNotice?.(tr("settings.agent.connectSwitched", { name: existing.name }));
        await load();
        return;
      }
      const result = await api.agents.save({
        profile: {
          id,
          name: probe.label,
          role: tr("settings.agent.connectRole", { name: probe.label }),
          cliKind: probe.kind as AgentProfileInput["cliKind"],
          ...(probe.path ? { cliBin: probe.path } : {}),
        },
        setDefault: true,
      });
      if (!result.ok) {
        setLocalError(result.error ?? tr("settings.agent.saveFailed"));
        return;
      }
      onNotice?.(tr("settings.agent.connectDone", { name: probe.label }));
      await load();
    } catch (err) {
      onError?.(err);
    } finally {
      setConnecting("");
    }
  };

  /**
   * 命令接入：把用户粘的那条命令交给主进程解析并落档。
   *
   * 与一键接入的分工：那一排是「探测到的」，这里是「探测不到的」——
   * 任何能接受提示词并输出到 stdout 的程序都能从这条路进来。
   */
  const connectByCommand = async (): Promise<void> => {
    const command = connectCommand.trim();
    if (!command || connecting) return;
    setConnecting("@command");
    setConnectOutput("");
    try {
      const result = await api.agents.connect({ command, setDefault: true });
      if (!result.ok) {
        setConnectOutput(result.error ?? tr("settings.agent.saveFailed"));
        return;
      }
      setConnectCommand("");
      setConnectOutput(
        tr(result.transport === "acp" ? "settings.agent.commandDoneAcp" : "settings.agent.commandDoneCli", {
          name: result.agent?.name ?? command,
          path: result.resolvedBin ?? "",
        }),
      );
      onNotice?.(tr("settings.agent.connectDone", { name: result.agent?.name ?? command }));
      await load();
    } catch (err) {
      onError?.(err);
    } finally {
      setConnecting("");
    }
  };

  const current = agents.find((agent) => agent.id === selected) ?? null;
  const readonly = Boolean(current?.builtin) && selected !== null;
  /**
   * 外部 CLI 探测结果：设置页一打开就拉一次，让用户直接看到「本机装了哪些」。
   * 这是「我下载了 Claude/codex/opencode 但没地方接」这个问题的正面回答。
   */
  const [probes, setProbes] = React.useState<
    (
      | { kind: string; label: string; bin: string; hint: string; available: boolean; path: string; docs?: string; supportsAcp?: boolean }
    )[]
  >([]);
  /** 正在一键接入的 CLI（防重复点击；接完就清空）。 */
  const [connecting, setConnecting] = React.useState<string>("");
  /** 命令接入的输入框与结果提示。 */
  const [connectCommand, setConnectCommand] = React.useState("");
  const [connectOutput, setConnectOutput] = React.useState("");
  const refreshProbes = React.useCallback(async (): Promise<void> => {
    try {
      const result = await api.agents.probeClis();
      if (result.ok) setProbes(result.clis);
    } catch (err) {
      onError?.(err);
    }
  }, [api, onError]);
  React.useEffect(() => {
    void refreshProbes();
  }, [refreshProbes]);

  const loopOptions = [
    { value: "", label: tr("settings.agent.loopDefault") },
    ...loops.map((loop) => ({ value: loop.id, label: loop.name })),
  ];
  const cliOptions = CLI_OPTIONS.map((option) => {
    const probe = probes.find((item) => item.kind === option.value);
    const suffix = option.value && probe ? (probe.available ? "（已安装）" : "（未检测到）") : "";
    return { value: option.value, label: tr(option.labelKey) + suffix };
  });

  return (
    <div>
      <div style={{ fontSize: 15, fontWeight: 700, color: BRAND.linen }}>{tr("settings.agent.head")}</div>
      <div style={S.note}>{tr("settings.agent.headHint")}</div>

      <div style={S.btns}>
        <Btn label={tr("settings.agent.new")} onClick={startNew} primary small />
        <Btn label={tr("settings.agent.reload")} onClick={() => void load()} small />
      </div>

      {agents.length === 0 ? (
        <div style={S.dashed}>{tr("settings.agent.empty")}</div>
      ) : (
        <div style={{ marginTop: 10 }}>
          {agents.map((agent) => (
            <div
              key={agent.id}
              style={{
                ...S.card,
                ...(selected === agent.id ? { borderColor: BRAND.borderStrong, background: "rgba(200,118,60,0.10)" } : {}),
              }}
            >
              <div style={S.rowBetween}>
                <button
                  type="button"
                  className="btn-ghost"
                  style={{ textAlign: "left", padding: 0, flex: 1, background: "transparent", border: "none" }}
                  onClick={() => selectAgent(agent)}
                >
                  <span style={S.metaTitle}>{agent.name}</span>
                  <span style={S.tag}>{agent.id}</span>
                  {agent.builtin ? <span style={S.tag}>{tr("settings.agent.builtin")}</span> : null}
                  {agent.id === defaultId ? <span style={S.tag}>{tr("settings.agent.isDefault")}</span> : null}
                  {agent.cliExposed === false ? <span style={S.tag}>{tr("settings.agent.cliHidden")}</span> : null}
                  <div style={{ ...S.note, marginTop: 2 }}>{agent.role}</div>
                </button>
                <span style={S.icons}>
                  {agent.id === defaultId ? null : (
                    <Btn label={tr("settings.agent.setDefault")} onClick={() => void setDefault(agent)} small />
                  )}
                  <Btn label={tr("settings.agent.duplicate")} onClick={() => copyAsNew(agent)} small />
                  {agent.builtin ? null : <Btn label={tr("settings.agent.delete")} onClick={() => void remove(agent)} small />}
                </span>
              </div>
            </div>
          ))}
        </div>
      )}

      {/*
        命令接入：探测只认预设表里的六家，其余（aider / goose / 自己写的脚本、
        装在非 PATH 位置、用 npx 跑、要额外参数的）都由这里解决。
        用户只要知道他平时怎么敲，就能接进来。
      */}
      <div style={{ ...S.card, marginTop: 14 }}>
        <div style={S.metaTitle}>{tr("settings.agent.commandHead")}</div>
        <div style={S.note}>{tr("settings.agent.commandHint")}</div>
        <div style={{ display: "flex", gap: 8, marginTop: 8 }}>
          <input
            style={{ ...S.input, flex: 1 }}
            value={connectCommand}
            placeholder={tr("settings.agent.commandPh")}
            onChange={(event) => setConnectCommand(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter") void connectByCommand();
            }}
            data-testid="agent-connect-command"
          />
          <Btn
            label={connecting === "@command" ? tr("settings.agent.connectBusy") : tr("settings.agent.connectAction")}
            small
            disabled={Boolean(connecting) || !connectCommand.trim()}
            onClick={() => void connectByCommand()}
          />
        </div>
        {connectOutput ? <div style={S.note}>{connectOutput}</div> : null}
      </div>

      {/* 一键接入：把本机已装的外部 CLI 直接变成智能体（用户的核心诉求）。 */}
      <div style={{ ...S.card, marginTop: 14 }}>
        <div style={S.metaTitle}>{tr("settings.agent.connectHead")}</div>
        <div style={S.note}>{tr("settings.agent.connectHint")}</div>
        <div style={S.btns}>
          <Btn label={tr("settings.agent.connectRefresh")} onClick={() => void refreshProbes()} small />
        </div>
        {probes.length === 0 ? (
          <div style={S.note}>{tr("settings.agent.connectProbing")}</div>
        ) : (
          probes.map((probe) => {
            const already = agents.find((agent) => agent.cliKind === probe.kind);
            return (
              <div key={probe.kind} style={{ ...S.rowBetween, padding: "6px 0", borderTop: `1px solid ${BRAND.border}` }}>
                <span style={{ display: "flex", flexDirection: "column", gap: 2, minWidth: 0 }}>
                  <span style={S.metaTitle}>
                    {probe.label}
                    {probe.available ? (
                      <span style={{ ...S.tag, marginLeft: 6, color: BRAND.ochreHover }}>{tr("settings.agent.connectInstalled")}</span>
                    ) : (
                      <span style={{ ...S.tag, marginLeft: 6 }}>{tr("settings.agent.connectMissing")}</span>
                    )}
                    {/* ACP 徽标：接之前就告诉用户「这家能逐字+思考+工具」，而不是接完才发现差别。 */}
                    <span style={{ ...S.tag, marginLeft: 6, color: probe.supportsAcp ? BRAND.ochreHover : undefined }}>
                      {probe.supportsAcp ? tr("settings.agent.connectAcp") : tr("settings.agent.connectPlain")}
                    </span>
                  </span>
                  <span style={{ ...S.note, marginTop: 0 }}>{probe.hint}</span>
                  {probe.available && probe.path ? (
                    <code style={S.code}>{probe.path}</code>
                  ) : probe.docs ? (
                    <code style={S.code}>{probe.docs}</code>
                  ) : null}
                </span>
                <span style={S.icons}>
                  {already ? (
                    <span style={S.tag}>{tr("settings.agent.connectAlready", { id: already.id })}</span>
                  ) : (
                    <Btn
                      label={
                        connecting === probe.kind
                          ? tr("settings.agent.connectBusy")
                          : tr("settings.agent.connectAction")
                      }
                      small
                      disabled={!probe.available || Boolean(connecting)}
                      onClick={() => void connectCli(probe)}
                    />
                  )}
                </span>
              </div>
            );
          })
        )}
      </div>

      {draft ? (
        <div style={{ ...S.card, marginTop: 14 }}>
          <div style={{ ...S.metaTitle, marginBottom: 6 }}>
            {selected ? tr("settings.agent.editing", { id: selected }) : tr("settings.agent.creating")}
          </div>
          {readonly ? <div style={S.note}>{tr("settings.agent.readonlyHint")}</div> : null}
          <label style={L.formRow}>
            <span style={L.formLabel}>{tr("settings.agent.fieldId")}</span>
            <input
              style={S.input}
              value={draft.id}
              disabled={readonly || Boolean(selected)}
              placeholder="code-reviewer"
              onChange={(event) => setDraft({ ...draft, id: event.target.value.trim().toLowerCase() })}
            />
          </label>
          <label style={L.formRow}>
            <span style={L.formLabel}>{tr("settings.agent.fieldName")}</span>
            <input
              style={S.input}
              value={draft.name}
              disabled={readonly}
              placeholder={tr("settings.agent.fieldNamePh")}
              onChange={(event) => setDraft({ ...draft, name: event.target.value })}
            />
          </label>
          <label style={L.formRow}>
            <span style={L.formLabel}>{tr("settings.agent.fieldRole")}</span>
            <input
              style={S.input}
              value={draft.role}
              disabled={readonly}
              placeholder={tr("settings.agent.fieldRolePh")}
              onChange={(event) => setDraft({ ...draft, role: event.target.value })}
            />
          </label>
          <label style={L.formRow}>
            <span style={L.formLabel}>{tr("settings.agent.fieldDescription")}</span>
            <input
              style={S.input}
              value={draft.description ?? ""}
              disabled={readonly}
              onChange={(event) => setDraft({ ...draft, description: event.target.value })}
            />
          </label>
          <label style={L.formRow}>
            <span style={L.formLabel}>{tr("settings.agent.fieldPrompt")}</span>
            <textarea
              style={{ ...S.input, minHeight: 110, resize: "vertical" }}
              value={draft.systemPromptAppend ?? ""}
              disabled={readonly}
              placeholder={tr("settings.agent.fieldPromptPh")}
              onChange={(event) => setDraft({ ...draft, systemPromptAppend: event.target.value })}
            />
          </label>
          <label style={L.formRow}>
            <span style={L.formLabel}>{tr("settings.agent.fieldLoop")}</span>
            <ConnectedSelect
              ariaLabel={tr("settings.agent.fieldLoop")}
              testId="agent-loop"
              menuTestId="agent-loop-menu"
              style={S.input}
              value={draft.loopId ?? ""}
              disabled={readonly}
              options={loopOptions}
              onChange={(value) => setDraft({ ...draft, loopId: value || undefined })}
            />
          </label>
          {/* 连接方式：这一轮的对话由谁执行（Loopsoar 自己的模型服务，或已装好的外部 CLI）。 */}
          <label style={L.formRow}>
            <span style={L.formLabel}>{tr("settings.agent.fieldCliKind")}</span>
            <ConnectedSelect
              ariaLabel={tr("settings.agent.fieldCliKind")}
              testId="agent-cli-kind"
              menuTestId="agent-cli-kind-menu"
              style={S.input}
              value={draft.cliKind ?? ""}
              disabled={readonly}
              options={cliOptions}
              onChange={(value) => {
                const picked = probes.find((item) => item.kind === value);
                setDraft({
                  ...draft,
                  cliKind: value ? (value as typeof draft.cliKind) : undefined,
                  // 选中已装的 CLI 时顺手把路径带上：用户点一下就能用，不用再找一次。
                  ...(picked?.available && picked.path ? { cliBin: picked.path } : {}),
                });
              }}
            />
          </label>
          {draft.cliKind ? (
            <>
              <label style={L.formRow}>
                <span style={L.formLabel}>{tr("settings.agent.fieldCliBin")}</span>
                <input
                  style={S.input}
                  value={draft.cliBin ?? ""}
                  disabled={readonly}
                  placeholder={probes.find((item) => item.kind === draft.cliKind)?.path || tr("settings.agent.fieldCliBinPh")}
                  onChange={(event) => setDraft({ ...draft, cliBin: event.target.value || undefined })}
                />
              </label>
              <label style={L.formRow}>
                <span style={L.formLabel}>{tr("settings.agent.fieldCliModel")}</span>
                <input
                  style={S.input}
                  value={draft.cliModel ?? ""}
                  disabled={readonly}
                  placeholder={tr("settings.agent.fieldCliModelPh")}
                  onChange={(event) => setDraft({ ...draft, cliModel: event.target.value || undefined })}
                />
              </label>
              {draft.cliKind === "custom" ? (
                <label style={L.formRow}>
                  <span style={L.formLabel}>{tr("settings.agent.fieldCliArgs")}</span>
                  <input
                    style={S.input}
                    value={(draft.cliArgs ?? []).join(" ")}
                    disabled={readonly}
                    placeholder="{prompt}"
                    onChange={(event) =>
                      setDraft({
                        ...draft,
                        cliArgs: event.target.value.trim() ? event.target.value.split(/\s+/).filter(Boolean) : undefined,
                      })
                    }
                  />
                </label>
              ) : null}
            </>
          ) : null}
          <label style={L.formRow}>
            <span style={L.formLabel}>{tr("settings.agent.fieldTools")}</span>
            <input
              style={S.input}
              value={(draft.toolAllowlist ?? []).join(", ")}
              disabled={readonly}
              placeholder={tr("settings.agent.fieldToolsPh")}
              onChange={(event) => {
                const raw = event.target.value;
                setDraft({ ...draft, toolAllowlist: raw.trim() ? raw.split(",").map((item) => item.trim()).filter(Boolean) : undefined });
              }}
            />
          </label>
          <div style={L.formRow}>
            <span style={L.formLabel}>{tr("settings.agent.fieldRounds")}</span>
            <input
              style={S.input}
              type="number"
              value={draft.maxRounds ?? ""}
              disabled={readonly}
              placeholder="80"
              onChange={(event) => {
                const value = Number(event.target.value);
                setDraft({ ...draft, maxRounds: Number.isFinite(value) && value > 0 ? Math.round(value) : undefined });
              }}
            />
          </div>
          <div style={L.formRow}>
            <span style={L.formLabel}>{tr("settings.agent.fieldCli")}</span>
            <label style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 12, color: BRAND.linen }}>
              <input
                type="checkbox"
                checked={draft.cliExposed !== false}
                disabled={readonly}
                onChange={(event) => setDraft({ ...draft, cliExposed: event.target.checked })}
              />
              {tr("settings.agent.fieldCliHint")}
            </label>
          </div>
          {localError ? <div style={S.errText}>{localError}</div> : null}
          {readonly ? null : (
            <div style={S.btns}>
              <Btn label={busy ? tr("settings.agent.saving") : tr("settings.agent.save")} onClick={() => void save(false)} primary small disabled={busy} />
              <Btn label={tr("settings.agent.saveDefault")} onClick={() => void save(true)} small disabled={busy} />
            </div>
          )}
        </div>
      ) : null}

      <div style={{ ...S.card, marginTop: 14 }}>
        <div style={S.metaTitle}>{tr("settings.agent.cliHead")}</div>
        <div style={S.note}>{tr("settings.agent.cliHint")}</div>
        <div style={S.note}>
          {tr("settings.agent.cliDir")}<code style={S.code}>{cliInfo?.agentsDir || "—"}</code>
        </div>
        <div style={S.note}>
          {tr("settings.agent.cliExposed")}
          {(cliInfo?.agents ?? []).length === 0
            ? tr("settings.agent.cliNone")
            : (cliInfo?.agents ?? []).map((agent) => agent.id).join(" · ")}
        </div>
        <pre style={L.codeBlock}>{tr("settings.agent.cliSample")}</pre>
      </div>
    </div>
  );
}
