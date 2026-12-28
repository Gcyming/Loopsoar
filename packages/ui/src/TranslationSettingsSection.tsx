/**
 * 设置 → 网页翻译：独立选择翻译供应商与模型，不改动聊天模型。
 * 配置保存在主进程 translation 域（configDir/translation.json）。
 */
import * as React from "react";
import { TranslationLanguageOptions } from "loopsoar-contracts/schemas";
import type { TranslationConfig, TranslationLanguage } from "loopsoar-contracts/schemas";
import { BRAND } from "./theme.js";
import { useT } from "./i18n.js";
import { Icon } from "./Icon.js";
import { Head, Field, In, Toggle, Seg, Btn } from "./settingsUi.js";
import AnchoredPopover from "./AnchoredPopover.js";
import { usePopover } from "./popover.js";
import { ConnectedSelect } from "./ConnectedSelect.js";
import type { PopoverPlacement } from "./popoverPosition.js";
import {
  attachedTriggerCornerClasses,
  sameAttachedGeometry,
  type AttachedGeometry,
} from "./attachedGeometry.js";
import type { ProviderItem, LoopsoarAPI } from "./types.js";

interface TranslationSettingsSectionProps {
  api: LoopsoarAPI | null;
  /** 设置页内跳到供应商分区；常规路径由 App/ChromePage 在同一管理标签里打开。 */
  onOpenProviders?: () => void;
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error ?? "unknown error");
}

const REASONING_KEYS: Record<string, string> = {
  none: "settings.translation.reasoningNone",
  minimal: "settings.translation.reasoningMinimal",
  low: "settings.translation.reasoningLow",
  medium: "settings.translation.reasoningMedium",
  high: "settings.translation.reasoningHigh",
  xhigh: "settings.translation.reasoningXHigh",
  max: "settings.translation.reasoningMax",
};

export function TranslationSettingsSection({ api, onOpenProviders }: TranslationSettingsSectionProps): React.ReactElement {
  const tr = useT();
  const [config, setConfig] = React.useState<TranslationConfig | null>(null);
  const [providers, setProviders] = React.useState<ProviderItem[]>([]);
  const [loading, setLoading] = React.useState(true);
  const [saving, setSaving] = React.useState(false);
  const [notice, setNotice] = React.useState<{ kind: "ok" | "error"; text: string } | null>(null);
  const [modelOpen, setModelOpen] = React.useState(false);
  const [modelGeometry, setModelGeometry] = React.useState<AttachedGeometry | null>(null);
  const modelTriggerRef = React.useRef<HTMLButtonElement | null>(null);
  const modelPanelId = React.useId();
  usePopover("translation-model", modelOpen, setModelOpen);
  const onModelPlacement = React.useCallback((_next: PopoverPlacement, nextGeometry?: AttachedGeometry): void => {
    const geometry = nextGeometry ?? null;
    setModelGeometry((previous) => (sameAttachedGeometry(previous, geometry) ? previous : geometry));
  }, []);

  React.useEffect(() => {
    if (!api?.translation) {
      setLoading(false);
      setNotice({ kind: "error", text: tr("settings.translation.unsupported") });
      return;
    }
    let cancelled = false;
    Promise.all([api.translation.getConfig(), api.settings.listProviders()])
      .then(([nextConfig, list]) => {
        if (cancelled) return;
        setConfig(nextConfig);
        setProviders(list?.items ?? []);
      })
      .catch((error: unknown) => {
        if (!cancelled) setNotice({ kind: "error", text: `${tr("settings.translation.readFailed")}: ${messageOf(error)}` });
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => { cancelled = true; };
  }, [api]);

  const selectedProvider = React.useMemo(
    () => providers.find((provider) => provider.id === config?.providerId) ?? null,
    [providers, config?.providerId],
  );
  const configuredModels = React.useMemo(() => {
    const ids: string[] = [];
    for (const model of [...(selectedProvider?.models ?? []).map((item) => item.id), selectedProvider?.model ?? ""]) {
      const id = model.trim();
      if (id && !ids.includes(id)) ids.push(id);
    }
    return ids;
  }, [selectedProvider]);
  const modelOptions = React.useMemo(() => {
    const ids = [...configuredModels];
    const configured = (config?.model ?? "").trim();
    if (configured && !ids.includes(configured)) ids.push(configured);
    return ids;
  }, [configuredModels, config?.model]);
  const selectedModelSpec = React.useMemo(
    () => selectedProvider?.models?.find((item) => item.id === config?.model.trim()) ?? null,
    [selectedProvider, config?.model],
  );
  const effortOptions = React.useMemo(() => {
    const values = (selectedModelSpec?.thinkingEfforts ?? []).map((value) => value.trim()).filter(Boolean);
    const current = (config?.reasoningEffort ?? "").trim();
    if (current && !values.includes(current)) values.push(current);
    return ["", ...Array.from(new Set(values))];
  }, [selectedModelSpec, config?.reasoningEffort]);
  const effortLabel = (value: string): string => {
    if (!value) return tr("settings.translation.reasoningModelDefault");
    const key = REASONING_KEYS[value.toLowerCase()];
    return key ? tr(key) : value;
  };

  const patch = (partial: Partial<TranslationConfig>): void => {
    setNotice(null);
    setConfig((previous) => (previous ? { ...previous, ...partial } : previous));
  };
  const chooseProvider = (id: string): void => {
    const provider = providers.find((item) => item.id === id) ?? null;
    const suggested = provider?.models?.find((item) => item.selected)?.id ?? provider?.models?.[0]?.id ?? provider?.model ?? "";
    patch({ providerId: provider?.id ?? null, model: suggested, reasoningEffort: "" });
  };
  const chooseModel = (id: string): void => {
    const supported = selectedProvider?.models?.find((item) => item.id === id)?.thinkingEfforts ?? [];
    const current = (config?.reasoningEffort ?? "").trim();
    patch({ model: id, reasoningEffort: current && supported.includes(current) ? current : "" });
  };
  const pickModelFromList = (id: string): void => {
    chooseModel(id);
    setModelOpen(false);
    window.requestAnimationFrame(() => modelTriggerRef.current?.focus());
  };
  const save = async (): Promise<void> => {
    if (!api?.translation || !config) return;
    setSaving(true);
    setNotice(null);
    try {
      const next = await api.translation.saveConfig(config);
      setConfig(next);
      setNotice({ kind: "ok", text: tr("settings.translation.savedNext") });
      window.dispatchEvent(new Event("loopsoar:translation-config"));
    } catch (error) {
      setNotice({ kind: "error", text: `${tr("settings.translation.saveFailed")}: ${messageOf(error)}` });
    } finally {
      setSaving(false);
    }
  };

  if (loading) {
    return (
      <div>
        <Head t={tr("settings.nav.translation.label")} h={tr("settings.nav.translation.hint")} />
        <div style={{ fontSize: 13, color: BRAND.linenMuted }}>{tr("settings.translation.loading")}</div>
      </div>
    );
  }
  if (!config) {
    return (
      <div>
        <Head t={tr("settings.nav.translation.label")} h={tr("settings.nav.translation.hint")} />
        <div role="alert" style={styles.error}>{notice?.text ?? tr("settings.translation.unsupported")}</div>
      </div>
    );
  }
  const modelId = config.model.trim();
  const currentEffort = (config.reasoningEffort ?? "").trim();
  const targetOptions = TranslationLanguageOptions.map((option) => ({
    value: option.id,
    label: `${option.label} · ${option.id}`,
  }));
  const providerOptions = providers.map((provider) => ({
    value: provider.id,
    label: `${provider.id}${provider.provider ? ` · ${provider.provider}` : ""}`,
  }));

  return (
    <div data-testid="translation-settings">
      <Head t={tr("settings.nav.translation.label")} h={tr("settings.nav.translation.hint")} />
      <Field l={tr("settings.translation.enabled")} h={tr("settings.translation.enabledHint")} anchor="translation-enabled">
        <Toggle v={config.enabled} on={(value) => patch({ enabled: value })} title={tr("settings.translation.enabled")} testId="translation-enabled" />
      </Field>
      <Field l={tr("settings.translation.silent")} h={tr("settings.translation.silentHint")} anchor="translation-silent">
        <Toggle v={config.silent} on={(value) => patch({ silent: value })} title={tr("settings.translation.silent")} testId="translation-silent-toggle" />
      </Field>
      {config.silent ? null : (
      <Field l={tr("settings.translation.prompt")} h={tr("settings.translation.promptHint")} anchor="translation-prompt">
        <Toggle v={config.showPrompt} on={(value) => patch({ showPrompt: value })} title={tr("settings.translation.prompt")} testId="translation-prompt-toggle" />
      </Field>
      )}
      <Field l={tr("settings.translation.target")} h={tr("settings.translation.targetHint")} anchor="translation-target">
        <ConnectedSelect
          ariaLabel={tr("settings.translation.target")}
          testId="translation-target"
          menuTestId="translation-target-menu"
          value={config.targetLanguage}
          options={targetOptions}
          onChange={(value) => patch({ targetLanguage: value as TranslationLanguage })}
          style={styles.select}
        />
      </Field>
      <Field l={tr("settings.translation.provider")} h={tr("settings.translation.providerHint")} anchor="translation-provider">
        <ConnectedSelect
          ariaLabel={tr("settings.translation.provider")}
          testId="translation-provider"
          menuTestId="translation-provider-menu"
          value={config.providerId ?? ""}
          options={providerOptions}
          onChange={chooseProvider}
          placeholder={tr("settings.translation.providerPlaceholder")}
          empty={providers.length === 0
            ? {
                title: tr("settings.translation.providerEmptyTitle"),
                description: tr("settings.translation.providerEmptyDesc"),
                actionLabel: onOpenProviders ? tr("settings.translation.providerEmptyAction") : undefined,
                onAction: onOpenProviders,
                actionTestId: "translation-provider-empty-action",
              }
            : undefined}
          style={styles.select}
        />
      </Field>
      <Field l={tr("settings.translation.model")} h={tr("settings.translation.modelHint")} anchor="translation-model">
        {/* 模型下拉走 Portal + fixed 定位：展开时悬浮在设置页上方，不占文档流、不推挤后面的设置项。 */}
        <div style={styles.modelField}>
          <button
            ref={modelTriggerRef}
            type="button"
            data-testid="translation-model-trigger"
            data-popover-trigger
            className={[
              "connected-model-trigger",
              modelOpen ? "is-open" : "",
              modelOpen && modelGeometry ? `is-${modelGeometry.placement.startsWith("top") ? "above" : "below"}` : "",
              modelOpen ? attachedTriggerCornerClasses(modelGeometry) : "",
            ].filter(Boolean).join(" ")}
            aria-haspopup="listbox"
            aria-expanded={modelOpen}
            aria-controls={modelPanelId}
            aria-label={tr("settings.translation.model")}
            title={modelId || tr("settings.translation.modelChoose")}
            style={styles.modelTrigger}
            onClick={() => {
              setModelGeometry(null);
              setModelOpen((open) => !open);
            }}
            onKeyDown={(event) => {
              if (!modelOpen || event.key !== "Escape") return;
              // 展开时焦点仍在触发按钮上，不属于 Portal 面板的子树；在这里拦住 Esc，
              // 只收起列表，避免继续冒泡到设置页把它一起关掉。
              event.preventDefault();
              event.stopPropagation();
              setModelOpen(false);
            }}
          >
            <span style={{ ...styles.modelTriggerText, ...(modelId ? styles.modelTriggerValue : {}) }}>
              {modelId || tr("settings.translation.modelChoose")}
            </span>
            <span aria-hidden="true" style={{ ...styles.modelChevron, ...(modelOpen ? styles.modelChevronOpen : {}) }}>▾</span>
          </button>
        </div>
        <AnchoredPopover
          anchorRef={modelTriggerRef}
          open={modelOpen}
          onClose={() => setModelOpen(false)}
          attached
          matchAnchorWidth
          placement="bottom-start"
          onPlacementChange={onModelPlacement}
        >
          <div
            id={modelPanelId}
            role="region"
            aria-label={tr("settings.translation.modelsTitle")}
            data-testid="translation-model-panel"
            style={styles.modelPanel}
            onKeyDown={(event) => {
              if (event.key !== "Escape") return;
              event.preventDefault();
              event.stopPropagation();
              setModelOpen(false);
              modelTriggerRef.current?.focus();
            }}
          >
              {modelOptions.length > 0 ? (
                <>
                  <div style={styles.modelListTitle}>{tr("settings.translation.modelsTitle")} · {modelOptions.length}</div>
                  <div
                    role="listbox"
                    tabIndex={0}
                    aria-label={tr("settings.translation.modelsTitle")}
                    data-testid="translation-model-list"
                    style={styles.modelList}
                  >
                    {modelOptions.map((id) => {
                      const active = modelId === id;
                      const spec = selectedProvider?.models?.find((item) => item.id === id);
                      const isDefault = Boolean(spec?.selected || selectedProvider?.model === id);
                      return (
                        <button
                          key={id}
                          type="button"
                          role="option"
                          aria-selected={active}
                          data-model-id={id}
                          title={id}
                          className={`connected-menu-row translation-model-row${active ? " is-active" : ""}`}
                          style={styles.modelRow}
                          onClick={() => pickModelFromList(id)}
                        >
                          <span style={styles.modelRowBody}>
                            <span style={styles.modelRowName}>{id}</span>
                            {isDefault || (spec?.thinkingEfforts && spec.thinkingEfforts.length > 0) ? (
                              <span style={styles.modelMeta}>
                                {isDefault ? <span style={styles.modelBadge}>{tr("settings.translation.modelEnabled")}</span> : null}
                                {spec?.thinkingEfforts && spec.thinkingEfforts.length > 0 ? (
                                  <span style={styles.modelEffortTag}>{spec.thinkingEfforts.join(" / ")}</span>
                                ) : null}
                              </span>
                            ) : null}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                </>
              ) : (
                <div style={styles.hint}>{tr("settings.translation.modelListEmpty")}</div>
              )}
              <div style={styles.manualLabel}>{tr("settings.translation.manualModel")}</div>
              <In v={config.model} ph={tr("settings.translation.modelPlaceholder")} on={(value) => chooseModel(value)} style={styles.modelInput} />
          </div>
        </AnchoredPopover>
      </Field>
      <Field l={tr("settings.translation.reasoning")} h={tr("settings.translation.reasoningHint")} anchor="translation-reasoning">
        <div style={styles.effortControl}>
          <div
            role="radiogroup"
            aria-label={tr("settings.translation.reasoning")}
            data-testid="translation-reasoning"
            style={styles.effortGroup}
          >
            {effortOptions.map((value) => {
              const active = currentEffort === value;
              const onlyOption = effortOptions.length === 1;
              return (
                <button
                  key={value || "default"}
                  type="button"
                  role="radio"
                  aria-checked={active}
                  data-effort={value || "default"}
                  data-testid={`translation-reasoning-${value || "default"}`}
                  disabled={onlyOption}
                  style={{
                    ...styles.effortOption,
                    ...(active ? styles.effortOptionActive : {}),
                    ...(onlyOption ? styles.effortOptionOnly : {}),
                  }}
                  onClick={() => {
                    if (!active) patch({ reasoningEffort: value });
                  }}
                >
                  {active ? <Icon name="check" size={12} style={styles.effortTick} /> : null}
                  <span>{effortLabel(value)}</span>
                </button>
              );
            })}
          </div>
          {effortOptions.length === 1 ? <div style={styles.effortHint}>{tr("settings.translation.reasoningUnavailable")}</div> : null}
        </div>
      </Field>
      <Field l={tr("settings.translation.mode")} h={tr("settings.translation.modeHint")} anchor="translation-mode">
        <Seg
          v={config.displayMode}
          opts={[["bilingual", tr("settings.translation.modeBilingual")], ["translated", tr("settings.translation.modeTranslated")]]}
          on={(value) => patch({ displayMode: value === "translated" ? "translated" : "bilingual" })}
        />
      </Field>
      <div style={styles.saveRow}>
        <Btn label={saving ? tr("settings.translation.saving") : tr("settings.translation.save")} onClick={() => { void save(); }} primary disabled={saving} />
        {notice ? (
          <span role={notice.kind === "error" ? "alert" : "status"} style={{ ...styles.notice, ...(notice.kind === "error" ? styles.error : styles.ok) }}>
            {notice.text}
          </span>
        ) : null}
      </div>
    </div>
  );
}

const styles: Record<string, React.CSSProperties> = {
  select: {
    width: "100%",
    maxWidth: 420,
    height: 34,
    padding: "0 10px",
    borderRadius: 8,
    border: `1px solid ${BRAND.borderStrong}`,
    background: BRAND.ink,
    color: BRAND.linen,
    fontSize: 13,
    outline: "none",
  },
  hint: { fontSize: 12, lineHeight: 1.55, color: BRAND.linenMuted, marginTop: 4 },
  modelField: { display: "flex", flexDirection: "column", alignItems: "stretch", width: "100%", maxWidth: 420, minWidth: 0 },
  modelTrigger: {
    appearance: "none",
    width: "100%",
    minHeight: 34,
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 10,
    padding: "6px 10px",
    borderRadius: 8,
    border: `1px solid ${BRAND.borderStrong}`,
    background: BRAND.ink,
    color: BRAND.linen,
    fontSize: 13,
    lineHeight: 1.45,
    textAlign: "left",
    cursor: "pointer",
    boxSizing: "border-box",
  },
  modelTriggerText: { flex: "1 1 auto", minWidth: 0, color: BRAND.linenMuted, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" },
  modelTriggerValue: { color: BRAND.linen, fontFamily: "ui-monospace, Consolas, monospace", fontSize: 12 },
  modelChevron: { flex: "none", fontSize: 11, lineHeight: 1, color: BRAND.linenMuted, transition: "transform 120ms ease" },
  modelChevronOpen: { transform: "rotate(180deg)" },
  modelPanel: {
    padding: 0,
    width: "100%",
    minWidth: 0,
    boxSizing: "border-box",
    display: "flex",
    flexDirection: "column",
  },
  modelListTitle: { fontSize: 11, fontWeight: 650, color: BRAND.linenMuted, padding: "4px 8px 6px" },
  modelList: {
    display: "flex",
    flexDirection: "column",
    gap: 2,
    width: "100%",
    maxHeight: 236,
    overflowY: "auto",
    overscrollBehavior: "contain",
    padding: 0,
    border: "none",
    background: "transparent",
    outline: "none",
    boxSizing: "border-box",
  },
  modelRow: {
    width: "100%",
    flex: "none",
    display: "flex",
    alignItems: "flex-start",
    padding: "7px 8px",
    border: "1px solid transparent",
    fontSize: 12,
    lineHeight: 1.55,
    boxSizing: "border-box",
  },
  modelRowBody: { flex: "1 1 auto", minWidth: 0, display: "flex", flexDirection: "column", alignItems: "flex-start", gap: 3 },
  modelRowName: { minWidth: 0, fontFamily: "ui-monospace, Consolas, monospace", fontSize: 12, lineHeight: 1.5, whiteSpace: "normal", wordBreak: "break-word", overflowWrap: "anywhere" },
  modelMeta: { display: "flex", alignItems: "center", flexWrap: "wrap", gap: "4px 6px", minWidth: 0 },
  modelBadge: { flex: "none", padding: "1px 6px", borderRadius: 999, fontSize: 10, lineHeight: "16px", color: BRAND.ochreHover, background: "rgba(200,118,60,0.13)" },
  modelEffortTag: { fontSize: 10, lineHeight: "17px", color: BRAND.linenFaint, whiteSpace: "normal", overflowWrap: "anywhere" },
  manualLabel: { marginTop: 10, marginBottom: 4, fontSize: 11, color: BRAND.linenMuted },
  modelInput: { width: "100%", maxWidth: "none", boxSizing: "border-box" },
  effortControl: { display: "flex", flexDirection: "column", alignItems: "flex-end", gap: 4, maxWidth: 560, minWidth: 0 },
  effortGroup: { display: "flex", flexWrap: "wrap", justifyContent: "flex-end", gap: 6 },
  effortOption: {
    appearance: "none",
    display: "inline-flex",
    alignItems: "center",
    gap: 4,
    minHeight: 30,
    padding: "5px 11px",
    borderRadius: 8,
    border: `1px solid ${BRAND.borderStrong}`,
    background: BRAND.ink,
    color: BRAND.linenMuted,
    fontSize: 12,
    lineHeight: 1.45,
    textAlign: "center",
    cursor: "pointer",
    boxSizing: "border-box",
    transition: "background 120ms ease, border-color 120ms ease, color 120ms ease",
  },
  effortOptionActive: { background: "rgba(200,118,60,0.17)", color: BRAND.linen, fontWeight: 650 },
  effortOptionOnly: { cursor: "default" },
  effortTick: { color: BRAND.ochreHover },
  effortHint: { maxWidth: 420, fontSize: 11, lineHeight: 1.5, color: BRAND.linenMuted, textAlign: "right" },
  saveRow: { display: "flex", alignItems: "center", flexWrap: "wrap", gap: 10, marginTop: 14 },
  notice: { fontSize: 12, lineHeight: 1.55, wordBreak: "break-word" },
  ok: { color: BRAND.linen },
  error: { color: "#ffb4b4" },
};

export default TranslationSettingsSection;
