/**
 * 网页翻译浮层（独立常驻子窗口，?popover=translation&tabId=…&url=…）。
 *
 * 与旧版画在主窗口地址栏里的面板不同：这里是主进程 chromePopover 管理的真实置顶窗口，
 * 原生 WebContentsView 无法遮挡它，因此不需要整页截图，也不会暂停/冻结网页。
 * 本组件在子窗口中直接调用 translation 域：读取配置、确认检测结果、发起/停止/恢复翻译、
 * 轮询进度、切换显示方式；从「选择模型」去设置时由主窗口接回，保存后再自动弹出。
 */
import * as React from "react";
import type { TranslationConfig, TranslationPageState } from "loopsoar-contracts/schemas";
import { BRAND } from "./theme.js";
import { useT } from "./i18n.js";
import { Icon } from "./Icon.js";
import { errorMessage, isHttp, TranslateGlyph, translationLanguageLabel } from "./TranslationPrompt.js";
import type { LoopsoarAPI } from "./types.js";

export interface TranslationPopoverProps {
  api: LoopsoarAPI | null;
  tabId: string;
  url: string;
}

const RETRY_DELAYS_MS = [350, 700, 1100, 1700, 2400];

export function TranslationPopover({ api, tabId, url }: TranslationPopoverProps): React.ReactElement {
  const tr = useT();
  const translation = api?.translation ?? null;
  const rootRef = React.useRef<HTMLDivElement | null>(null);
  const [config, setConfig] = React.useState<TranslationConfig | null>(null);
  const [pageState, setPageState] = React.useState<TranslationPageState | null>(null);
  const [loaded, setLoaded] = React.useState(false);
  const [localError, setLocalError] = React.useState<string | null>(null);
  const [modeSaving, setModeSaving] = React.useState(false);
  const [modeError, setModeError] = React.useState<string | null>(null);

  // 独立浮层窗口没有自适应高度：量取内容自然高度并汇报主进程，只改窗口高度、不重建。
  // 卡片外还有 8px 透明边距 ×2 + 1px 边框 ×2，共 18px。
  React.useLayoutEffect(() => {
    const node = rootRef.current;
    const ui = api?.ui;
    if (!node || typeof ui?.resizePopover !== "function") return;
    let frame = 0;
    let lastHeight = -1;
    let disposed = false;
    const report = (): void => {
      frame = 0;
      if (disposed) return;
      const natural = Math.max(node.scrollHeight, node.getBoundingClientRect().height);
      const height = Math.min(2400, Math.ceil(natural + 18));
      if (!Number.isFinite(height) || height < 64 || height === lastHeight) return;
      lastHeight = height;
      void ui.resizePopover({ height }).then((result) => {
        if (!result?.ok && lastHeight === height) lastHeight = -1;
      }).catch(() => {
        if (lastHeight === height) lastHeight = -1;
      });
    };
    const schedule = (): void => {
      if (frame || disposed) return;
      frame = window.requestAnimationFrame(report);
    };
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(schedule);
    observer?.observe(node);
    window.addEventListener("resize", schedule);
    schedule();
    return () => {
      disposed = true;
      if (frame) window.cancelAnimationFrame(frame);
      observer?.disconnect();
      window.removeEventListener("resize", schedule);
    };
  }, [api]);

  // 每次浮层打开都重新确认当前页面（通常命中主窗口刚完成的检测，毫秒级返回）。
  React.useEffect(() => {
    if (!translation || !tabId || !url || !isHttp(url)) {
      setLoaded(true);
      return;
    }
    let cancelled = false;
    let stateTimer = 0;
    let retry = 0;
    setConfig(null);
    setPageState(null);
    setLoaded(false);
    setLocalError(null);
    setModeError(null);

    const loadConfig = async (): Promise<void> => {
      try {
        const next = await translation.getConfig();
        if (cancelled || !next) return;
        setConfig((previous) => (previous && JSON.stringify(previous) === JSON.stringify(next) ? previous : next));
      } catch { /* 壳层尚未装配翻译域时仍由页头状态兜底 */ }
    };
    const inspect = async (): Promise<void> => {
      try {
        const next = await translation.inspect({ tabId, url });
        if (cancelled) return;
        setPageState(next);
        setLoaded(true);
        const needsRetry =
          next.phase === "idle" ||
          next.phase === "unsupported" ||
          (next.phase === "same" && next.detection?.language === "und");
        if (needsRetry && retry < RETRY_DELAYS_MS.length) {
          const delay = RETRY_DELAYS_MS[retry] ?? 1000;
          retry += 1;
          stateTimer = window.setTimeout(() => { void inspect(); }, delay);
        }
      } catch (error) {
        if (cancelled) return;
        setLocalError(errorMessage(error));
        setLoaded(true);
      }
    };
    void loadConfig();
    const configTimer = window.setInterval(() => { void loadConfig(); }, 2500);
    void inspect();
    return () => {
      cancelled = true;
      window.clearInterval(configTimer);
      window.clearTimeout(stateTimer);
    };
  }, [translation, tabId, url]);

  const phase = pageState?.phase ?? "idle";
  // 翻译进行中轮询进度；任务结束后自动停止轮询。
  React.useEffect(() => {
    if (!translation || !tabId || phase !== "translating") return;
    let cancelled = false;
    const timer = window.setInterval(() => {
      void translation.getState({ tabId }).then((next) => {
        if (cancelled || next.url !== url) return;
        setPageState((previous) => (previous && JSON.stringify(previous) === JSON.stringify(next) ? previous : next));
      }).catch(() => undefined);
    }, 500);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [translation, tabId, url, phase]);

  const close = (): void => { void api?.ui?.closePopover().catch(() => undefined); };
  const startTranslation = async (): Promise<void> => {
    if (!translation) return;
    setLocalError(null);
    try {
      const next = await translation.start({ tabId, url });
      setPageState(next);
    } catch (error) {
      setLocalError(errorMessage(error));
    }
  };
  const stopTranslation = async (): Promise<void> => {
    if (!translation) return;
    try {
      const next = await translation.cancel({ tabId });
      setPageState(next);
    } catch (error) {
      setLocalError(errorMessage(error));
    }
  };
  const restoreOriginal = async (): Promise<void> => {
    if (!translation) return;
    setLocalError(null);
    try {
      const next = await translation.restore({ tabId });
      setPageState(next);
    } catch (error) {
      setLocalError(errorMessage(error));
    }
  };
  const applyDisplayMode = async (displayMode: TranslationConfig["displayMode"]): Promise<void> => {
    if (!translation || !config || modeSaving || config.displayMode === displayMode) return;
    setModeError(null);
    setModeSaving(true);
    try {
      const next = await translation.saveConfig({ ...config, displayMode });
      setConfig(next);
    } catch (error) {
      setModeError(errorMessage(error));
    } finally {
      setModeSaving(false);
    }
  };
  /**
   * 去设置里挑模型：先通知主窗口打开「网页翻译」分区（并记住保存后重新弹出浮层），
   * 紧接着补一次 closePopover；主进程 popoverAction 本身也会关闭本窗口。
   */
  const openTranslationSettings = (): void => {
    const ui = api?.ui;
    if (!ui) return;
    void ui.popoverAction({ action: "openSettings", payload: { section: "translation" } }).catch(() => undefined);
    void ui.closePopover().catch(() => undefined);
  };

  const detection = pageState?.detection ?? null;
  const foreign = Boolean(detection?.isForeign);
  const languageName = translationLanguageLabel(tr, detection?.language ?? "und");
  const targetName = config ? translationLanguageLabel(tr, config.targetLanguage) : "";
  const model = config?.model.trim() ?? "";
  const modelReady = Boolean(config?.providerId && model);
  const progress = pageState?.progress ?? null;
  const percent = progress && progress.total > 0 ? Math.min(100, Math.round((progress.done / progress.total) * 100)) : 0;
  const errorText = localError || pageState?.error || null;
  const displayedMode = config?.displayMode === "translated" ? "translation.startTranslated" : "translation.startBilingual";

  const renderModeControl = (): React.ReactElement => (
    <div style={styles.modeBlock}>
      <div style={styles.modeLabel}>{tr("translation.displayMode")}</div>
      <div role="group" aria-label={tr("translation.displayMode")} style={styles.modeSeg} aria-busy={modeSaving}>
        {(["bilingual", "translated"] as const).map((mode) => {
          const active = config?.displayMode === mode;
          return (
            <button
              key={mode}
              type="button"
              aria-pressed={active}
              data-testid={`translation-mode-${mode}`}
              disabled={modeSaving}
              style={{ ...styles.modeOption, ...(active ? styles.modeOptionActive : {}), ...(modeSaving ? styles.disabled : {}) }}
              onClick={() => { void applyDisplayMode(mode); }}
            >
              <span style={styles.modeOptionTitle}>{tr(mode === "bilingual" ? "translation.modeBilingual" : "translation.modeTranslated")}</span>
              <span style={styles.modeOptionHint}>{tr(mode === "bilingual" ? "translation.modeBilingualHint" : "translation.modeTranslatedHint")}</span>
            </button>
          );
        })}
      </div>
      {modeError ? <div role="alert" style={styles.inlineError}>{tr("translation.modeSaveFailed", { error: modeError })}</div> : null}
    </div>
  );

  const renderBody = (): React.ReactElement => {
    if (!translation || !tabId || !url || !isHttp(url) || !loaded || !config || phase === "idle" || phase === "detecting") {
      return (
        <div style={styles.body}>
          <div style={styles.statusRow}>
            <span style={styles.liveDot} aria-hidden="true" />
            <span style={styles.statusLine} aria-live="polite">{tr("translation.preparing")}</span>
          </div>
        </div>
      );
    }
    if (errorText) {
      return (
        <div style={styles.body}>
          <div role="alert" style={styles.errorBox}>{tr("translation.failed", { error: errorText })}</div>
          <div style={styles.actions}>
            {modelReady ? <button type="button" style={styles.primaryBtn} onClick={() => { void startTranslation(); }}>{tr("translation.retry")}</button> : null}
            {progress && progress.done > 0 ? <button type="button" style={styles.secondaryBtn} onClick={() => { void restoreOriginal(); }}>{tr("translation.restore")}</button> : null}
            {!modelReady ? <button type="button" style={styles.primaryBtn} onClick={openTranslationSettings}>{tr("translation.chooseModel")}</button> : (
              <button type="button" style={styles.ghostBtn} onClick={openTranslationSettings}>{tr("translation.chooseModel")}</button>
            )}
          </div>
        </div>
      );
    }
    if (phase === "unsupported" || phase === "same" || !foreign) {
      return (
        <div style={styles.body}>
          <div role="status" style={styles.statusLine}>{tr("translation.pageUnavailable")}</div>
        </div>
      );
    }
    if (phase === "translating") {
      return (
        <div style={styles.body}>
          <div style={styles.statusRow}>
            <span style={styles.liveDot} aria-hidden="true" />
            <span style={styles.statusLine} aria-live="polite">
              {!progress || progress.total <= 0
                ? tr("translation.preparing")
                : tr("translation.progress", { done: progress.done, total: progress.total, batch: progress.batchesDone, batches: progress.batchesTotal })}
            </span>
            {progress && progress.total > 0 ? <span style={styles.percent}>{percent}%</span> : null}
          </div>
          <div style={styles.progressTrack} aria-hidden="true"><div style={{ ...styles.progressFill, width: `${percent}%` }} /></div>
          <div style={styles.actions}>
            <button type="button" style={styles.secondaryBtn} onClick={() => { void stopTranslation(); }}>{tr("translation.stop")}</button>
          </div>
        </div>
      );
    }
    if (phase === "translated" || phase === "partial") {
      return (
        <div style={styles.body}>
          <div role="status" style={styles.statusRow}>
            <span style={styles.doneCheck}><Icon name="check" size={12} /></span>
            <span style={styles.statusLine}>
              {phase === "translated" ? tr("translation.translated", { target: targetName }) : tr("translation.partial")}
            </span>
          </div>
          {progress && progress.total > 0 ? (
            <div style={styles.meta}>{tr("translation.batches", { done: progress.done, total: progress.total })}</div>
          ) : null}
          <div style={styles.actions}>
            {phase === "partial" && modelReady ? <button type="button" style={styles.primaryBtn} onClick={() => { void startTranslation(); }}>{tr("translation.retry")}</button> : null}
            <button type="button" style={phase === "translated" ? styles.primaryBtn : styles.secondaryBtn} onClick={() => { void restoreOriginal(); }}>{tr("translation.restore")}</button>
            <button type="button" style={styles.ghostBtn} onClick={openTranslationSettings}>{tr("translation.chooseModel")}</button>
          </div>
        </div>
      );
    }
    if (!modelReady || phase === "cancelled") {
      return (
        <div style={styles.body}>
          {phase === "cancelled" ? (
            <div style={styles.statusRow}>
              <span style={styles.pauseIcon} aria-hidden="true">Ⅱ</span>
              <span style={styles.statusLine}>{tr("translation.cancelled")}</span>
            </div>
          ) : null}
          {!modelReady ? (
            <>
              <div style={styles.noModel}>{tr("translation.noModel")}</div>
              <div style={styles.meta}>{tr("translation.noModelHint")}</div>
            </>
          ) : null}
          <div style={styles.actions}>
            {modelReady ? <button type="button" style={styles.primaryBtn} onClick={() => { void startTranslation(); }}>{tr("translation.resume")}</button> : null}
            {phase === "cancelled" || (progress && progress.done > 0) ? <button type="button" style={styles.secondaryBtn} onClick={() => { void restoreOriginal(); }}>{tr("translation.restore")}</button> : null}
            {!modelReady ? <button type="button" style={styles.primaryBtn} onClick={openTranslationSettings}>{tr("translation.chooseModel")}</button> : (
              <button type="button" style={styles.ghostBtn} onClick={openTranslationSettings}>{tr("translation.chooseModel")}</button>
            )}
          </div>
        </div>
      );
    }
    return (
      <div style={styles.body}>
        <div style={styles.actions}>
          <button type="button" style={styles.primaryBtn} onClick={() => { void startTranslation(); }}>{tr(displayedMode)}</button>
          <button type="button" style={styles.ghostBtn} onClick={openTranslationSettings}>{tr("translation.chooseModel")}</button>
        </div>
      </div>
    );
  };

  const showPrompt = Boolean(config && loaded && foreign && phase !== "idle" && phase !== "detecting" && phase !== "unsupported" && phase !== "same" && !errorText);
  return (
    <div ref={rootRef} className="translation-popover" style={styles.root}>
      <div style={styles.content}>
        <div style={styles.header}>
          <span style={styles.headerIcon}><TranslateGlyph size={17} /></span>
          <div style={styles.headerText}>
            <div style={styles.headerTitle}>{tr("translation.promptTitle")}</div>
            {modelReady ? <div style={styles.modelLine} title={model}>{tr("translation.modelLine", { model })}</div> : null}
          </div>
          <button type="button" className="icon-btn" style={styles.closeButton} aria-label={tr("translation.close")} title={tr("translation.close")} data-testid="translation-close" onClick={close}>
            <svg width="13" height="13" viewBox="0 0 14 14" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" aria-hidden="true"><path d="M2 2l10 10M12 2L2 12" /></svg>
          </button>
        </div>
        {showPrompt && config ? (
          <>
            <div style={styles.promptText}>{tr("translation.promptBody", { language: languageName, target: targetName })}</div>
            <div style={styles.detectRow}>
              <span style={styles.langPill}>{languageName}</span>
              <svg width="16" height="10" viewBox="0 0 16 10" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" style={styles.arrow}><path d="M1 5h13M10.5 1.5L14 5l-3.5 3.5" /></svg>
              <span style={{ ...styles.langPill, ...styles.langPillTarget }}>{targetName}</span>
            </div>
            {renderModeControl()}
          </>
        ) : null}
        {renderBody()}
      </div>
      <div style={styles.privacy}>{tr("translation.privacy")}</div>
    </div>
  );
}

const styles: Record<string, React.CSSProperties> = {
  root: {
    width: "100%",
    boxSizing: "border-box",
    display: "flex",
    flexDirection: "column",
    flex: "0 1 auto",
    minHeight: 0,
    padding: "14px 16px 12px",
    color: BRAND.linen,
    textAlign: "left",
    fontFamily: 'system-ui, -apple-system, "Segoe UI", "Microsoft YaHei", sans-serif',
    overflowY: "auto",
    overflowX: "hidden",
  },
  content: { display: "flex", flexDirection: "column", paddingBottom: 8 },
  header: { display: "flex", alignItems: "center", gap: 10, marginBottom: 10 },
  headerIcon: { width: 32, height: 32, borderRadius: 10, display: "inline-flex", alignItems: "center", justifyContent: "center", flex: "none", color: BRAND.ochreHover, background: "rgba(200,118,60,0.14)", border: `1px solid ${BRAND.borderStrong}` },
  headerText: { flex: 1, minWidth: 0 },
  headerTitle: { fontSize: 14, fontWeight: 680, letterSpacing: 0.1, lineHeight: "19px" },
  modelLine: { marginTop: 1, fontSize: 11, lineHeight: "16px", color: BRAND.linenMuted, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" },
  closeButton: { width: 26, height: 26, padding: 0, display: "inline-flex", alignItems: "center", justifyContent: "center", flex: "none", color: BRAND.linenMuted, borderRadius: 8 },
  promptText: { fontSize: 13, lineHeight: 1.6, color: BRAND.linen, opacity: 0.88, marginBottom: 9 },
  detectRow: { display: "flex", alignItems: "center", gap: 7, marginBottom: 12 },
  langPill: { padding: "3px 10px", borderRadius: 999, fontSize: 12, fontWeight: 600, lineHeight: "18px", background: "rgba(255,255,255,0.06)", border: "1px solid rgba(255,255,255,0.09)", color: BRAND.linen, whiteSpace: "nowrap" },
  langPillTarget: { background: "rgba(200,118,60,0.16)", borderColor: BRAND.borderStrong, color: BRAND.ochreHover },
  arrow: { color: BRAND.linenFaint, flex: "none" },
  modeBlock: { marginBottom: 10 },
  modeLabel: { fontSize: 11, fontWeight: 600, letterSpacing: 0.4, color: BRAND.linenMuted, marginBottom: 5 },
  modeSeg: { display: "grid", gridTemplateColumns: "1fr 1fr", gap: 3, padding: 3, borderRadius: 11, background: "rgba(0,0,0,0.24)", border: `1px solid ${BRAND.border}` },
  modeOption: { appearance: "none", border: "1px solid transparent", borderRadius: 8, padding: "6px 8px", background: "transparent", color: BRAND.linenMuted, cursor: "pointer", display: "flex", flexDirection: "column", alignItems: "flex-start", gap: 1, textAlign: "left", transition: "background 140ms ease, border-color 140ms ease, color 140ms ease" },
  modeOptionActive: { background: "rgba(200,118,60,0.17)", borderColor: BRAND.borderStrong, color: BRAND.linen },
  modeOptionTitle: { fontSize: 12, fontWeight: 650, lineHeight: "17px" },
  modeOptionHint: { fontSize: 10, lineHeight: "14px", opacity: 0.72, whiteSpace: "nowrap" },
  disabled: { opacity: 0.6, cursor: "default" },
  body: { display: "flex", flexDirection: "column", gap: 9, paddingTop: 1 },
  statusRow: { display: "flex", alignItems: "flex-start", gap: 7 },
  statusLine: { flex: 1, fontSize: 13, lineHeight: 1.55, color: BRAND.linen, wordBreak: "break-word" },
  liveDot: { width: 7, height: 7, borderRadius: 999, marginTop: 6, flex: "none", background: "var(--ls-accent, #c8763c)", boxShadow: "0 0 0 3px rgba(200,118,60,0.16)" },
  doneCheck: { width: 17, height: 17, borderRadius: 999, display: "inline-flex", alignItems: "center", justifyContent: "center", flex: "none", marginTop: 1, color: "#1c1208", background: "var(--ls-accent, #c8763c)" },
  pauseIcon: { width: 17, height: 17, borderRadius: 999, display: "inline-flex", alignItems: "center", justifyContent: "center", flex: "none", marginTop: 1, fontSize: 10, fontWeight: 700, color: BRAND.linenMuted, background: "rgba(255,255,255,0.08)" },
  percent: { fontSize: 12, lineHeight: "18px", fontWeight: 650, color: BRAND.ochreHover, fontVariantNumeric: "tabular-nums" },
  meta: { fontSize: 11, lineHeight: 1.55, color: BRAND.linenMuted, wordBreak: "break-word" },
  noModel: { fontSize: 13, fontWeight: 600, color: BRAND.ochreHover },
  errorBox: { fontSize: 12, lineHeight: 1.6, padding: "8px 10px", borderRadius: 8, background: "rgba(224,92,92,0.12)", border: "1px solid rgba(224,92,92,0.3)", color: "#ffb4b4", wordBreak: "break-word" },
  inlineError: { fontSize: 11, lineHeight: 1.5, marginTop: 5, color: "#ffb4b4" },
  progressTrack: { height: 5, borderRadius: 999, overflow: "hidden", background: "rgba(255,255,255,0.08)" },
  progressFill: { height: "100%", borderRadius: 999, background: "linear-gradient(90deg, var(--ls-accent, #c8763c), #e3a468)", transition: "width 260ms ease" },
  actions: { display: "flex", flexWrap: "wrap", gap: 8, alignItems: "center" },
  primaryBtn: { appearance: "none", border: "none", borderRadius: 9, padding: "7px 13px", fontSize: 12, fontWeight: 650, cursor: "pointer", color: "#1c1208", background: "var(--ls-accent, #c8763c)", transition: "filter 140ms ease" },
  secondaryBtn: { appearance: "none", borderRadius: 9, padding: "6px 12px", fontSize: 12, fontWeight: 550, cursor: "pointer", color: BRAND.linen, background: "rgba(255,255,255,0.07)", border: `1px solid ${BRAND.borderStrong}` },
  ghostBtn: { appearance: "none", border: "none", borderRadius: 8, padding: "6px 7px", fontSize: 12, fontWeight: 550, cursor: "pointer", color: BRAND.linenMuted, background: "transparent" },
  privacy: { marginTop: 0, paddingTop: 8, borderTop: `1px solid ${BRAND.border}`, fontSize: 10, lineHeight: 1.55, color: BRAND.linenFaint },
};

export default React.memo(TranslationPopover);
