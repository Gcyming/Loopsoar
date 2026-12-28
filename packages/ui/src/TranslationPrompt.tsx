/**
 * 地址栏网页翻译入口：外语页面按设置自动询问或静默开始，图标常驻地址栏右侧（星标左边）。
 * 静默翻译不会在网页上另画气泡：进度直接填在地址栏按钮里，点击按钮才打开翻译选项。
 *
 * 翻译面板由 `PopoverApp` 的独立浮层子窗口渲染（?popover=translation&tabId=…&url=…）：
 * 主窗口 DOM 在原生 WebContentsView 下方，旧版把询问面板画在地址栏内，只能靠整页截图
 * 垫在原生视图上并暂停网页来显示 —— 面板停驻期间页面不能滚动、点击也不生效。
 * 现在主窗口只负责（1）检测页面是否外语，（2）管理触发图标，（3）用屏幕坐标打开子窗口。
 * 检测、翻译进度与询问面板的交互都由浮层里的 TranslationPopover 直接走 translation 域。
 */
import * as React from "react";
import type { TranslationConfig, TranslationPageState } from "loopsoar-contracts/schemas";
import { BRAND } from "./theme.js";
import { getLanguage, useT } from "./i18n.js";
import type { LoopsoarAPI } from "./types.js";

export interface TranslationPromptProps {
  api: LoopsoarAPI | null;
  tabId?: string;
  url: string;
  loading: boolean;
  onOpenSettings?: () => void;
}

export function TranslateGlyph({ size = 16 }: { size?: number }): React.ReactElement {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M4 5h9M8.5 3v2M11.5 5c-.7 3.2-2.8 6.1-6 8.3M7.5 8.3c1.2 2.2 3.1 3.9 5.7 5.1" />
      <path d="M13.5 20l3.8-9 3.8 9M14.9 17h5" />
    </svg>
  );
}

export function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  return String(error ?? "unknown error");
}

export function isHttp(url: string): boolean {
  try {
    const parsed = new URL(url);
    return parsed.protocol === "http:" || parsed.protocol === "https:";
  } catch {
    return false;
  }
}

/** 把检测出的语言码映射为当前界面语言下的名称。 */
export function translationLanguageLabel(tr: (key: string, params?: Record<string, string | number>) => string, code: string): string {
  const base = code === "zh-TW" ? "zh-TW" : code.startsWith("zh") ? "zh" : code.slice(0, 2).toLowerCase();
  const key = `translation.lang.${base}`;
  const label = tr(key);
  return label === key ? code.toUpperCase() : label;
}

/**
 * 按钮内部的液面：下半是主题赭石色，液面由一条周期性波浪构成。
 * 波浪单独平移（不随进度轮询重挂载），所以每次轮询只改变液面高度，不会让波峰瞬间跳位。
 */
function TranslationButtonWave({ percent, complete, animating }: { percent: number; complete: boolean; animating: boolean }): React.ReactElement {
  if (complete || percent >= 100) {
    return (
      <span style={styles.progressLayer} aria-hidden="true">
        <span style={styles.progressSolid} />
      </span>
    );
  }
  return (
    <span style={styles.progressLayer} aria-hidden="true">
      <span style={{ ...styles.progressBase, height: `max(0px, calc(${percent}% - 3px))` }} />
      {percent > 0 ? (
        <svg className={`translation-progress-wave${animating ? " translation-progress-wave-drift" : ""}`} style={{ bottom: `calc(${percent}% - 4px)` }} width="48" height="8" viewBox="0 0 48 8" preserveAspectRatio="none" focusable="false">
          <path
            d="M0 4 Q2 1 4 4 T8 4 T12 4 T16 4 T20 4 T24 4 T28 4 T32 4 T36 4 T40 4 T44 4 T48 4 L48 8 L0 8 Z"
            fill="var(--ls-accent, #c8763c)"
          />
        </svg>
      ) : null}
    </span>
  );
}

export function TranslationPrompt({ api, tabId, url, loading }: TranslationPromptProps): React.ReactElement | null {
  const tr = useT();
  const [config, setConfig] = React.useState<TranslationConfig | null>(null);
  const [state, setState] = React.useState<TranslationPageState | null>(null);
  const [popupOpen, setPopupOpen] = React.useState(false);
  /** 检测到外语后先提交结果，等地址栏图标真正挂载再由 effect 取它的坐标打开子窗口。 */
  const [pendingAutoOpen, setPendingAutoOpen] = React.useState(false);
  const iconRef = React.useRef<HTMLButtonElement | null>(null);
  const popupOpenRef = React.useRef(false);
  const popupRequestRef = React.useRef(0);
  /** 从提示浮层进入设置并保存后，把浮层接回来，不必再找一次地址栏图标。 */
  const reopenAfterSettingsRef = React.useRef(false);
  const reopenRef = React.useRef<(() => void) | null>(null);
  const requestRef = React.useRef(0);
  const dismissedRef = React.useRef<Set<string>>(new Set());
  /** 同一页面访问只静默启动一次：用户恢复原文后，不因轮询或重渲染再次偷偷翻译。 */
  const silentAttemptedRef = React.useRef<Set<string>>(new Set());
  const commitState = React.useCallback((next: TranslationPageState): void => {
    setState((previous) => {
      if (previous && previous.url === next.url && previous.revision > next.revision) return previous;
      return previous && JSON.stringify(previous) === JSON.stringify(next) ? previous : next;
    });
  }, []);

  const markPopup = React.useCallback((next: boolean): void => {
    popupOpenRef.current = next;
    setPopupOpen(next);
  }, []);

  const closePopup = React.useCallback((): void => {
    popupRequestRef.current += 1;
    markPopup(false);
    void api?.ui?.closePopover().catch(() => undefined);
  }, [api, markPopup]);

  /**
   * 在地址栏图标正下方打开翻译浮层子窗口。anchor 用主窗口渲染坐标（CSS px），
   * 主进程 chromePopover 转成屏幕矩形并跟随主窗口移动/缩放。
   */
  const openPopup = React.useCallback(async (): Promise<boolean> => {
    const ui = api?.ui;
    const icon = iconRef.current;
    if (!ui?.openPopover || !tabId || !url || !icon) return false;
    const rect = icon.getBoundingClientRect();
    const request = ++popupRequestRef.current;
    try {
      const result = await ui.openPopover({
        kind: "translation",
        anchor: { x: rect.x, y: rect.y, width: rect.width, height: rect.height },
        lang: getLanguage(),
        tabId,
        url,
      });
      if (request !== popupRequestRef.current) return false;
      if (result?.ok) markPopup(true);
      return Boolean(result?.ok);
    } catch (error) {
      if (request === popupRequestRef.current) {
        console.warn("[translation] 打开翻译浮层失败", errorMessage(error));
      }
      return false;
    }
  }, [api, tabId, url, markPopup]);

  reopenRef.current = (): void => {
    if (!popupOpenRef.current) void openPopup();
  };

  // 配置可能刚在设置页保存：定时轮询 + 窗口聚焦/设置保存事件时拉取，只在实际变化时更新状态。
  React.useEffect(() => {
    const translation = api?.translation;
    if (!translation) return;
    let cancelled = false;
    const load = async (): Promise<void> => {
      try {
        const next = await translation.getConfig();
        if (cancelled || !next) return;
        setConfig((previous) => (JSON.stringify(previous) === JSON.stringify(next) ? previous : next));
      } catch { /* 壳层尚未装配翻译域：按未配置处理 */ }
    };
    const onConfigChanged = (): void => {
      void load();
      if (reopenAfterSettingsRef.current) {
        reopenAfterSettingsRef.current = false;
        reopenRef.current?.();
      }
    };
    void load();
    const timer = window.setInterval(() => { void load(); }, 2500);
    window.addEventListener("focus", load);
    window.addEventListener("loopsoar:translation-config", onConfigChanged);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
      window.removeEventListener("focus", load);
      window.removeEventListener("loopsoar:translation-config", onConfigChanged);
    };
  }, [api]);

  // 浮层被任何一方关掉（关闭按钮 / Esc / 点击网页 / 切换成别的浮层）：同步收起按钮高亮。
  React.useEffect(() => {
    if (!api?.on) return;
    const offClosed = api.on("chrome:popoverClosed", () => markPopup(false));
    return () => { offClosed?.(); };
  }, [api, markPopup]);

  // 用户从浮层里点「选择翻译模型…」：记下意图，设置保存后自动接回翻译浮层。
  React.useEffect(() => {
    const onSettingsOpened = (): void => { reopenAfterSettingsRef.current = true; };
    window.addEventListener("loopsoar:translation-settings-opened", onSettingsOpened);
    return () => window.removeEventListener("loopsoar:translation-settings-opened", onSettingsOpened);
  }, []);

  // 新标签 / 新网址 / 重新加载：收起旧页面的翻译浮层，作废尚未 resolve 的打开请求。
  React.useEffect(() => {
    // 用户只对这一次页面访问关掉询问；重新加载、换地址或回到该标签时应重新检测并询问。
    dismissedRef.current.clear();
    if (loading && tabId) silentAttemptedRef.current.delete(`${tabId}|${url}`);
    reopenAfterSettingsRef.current = false;
    popupRequestRef.current += 1;
    setPendingAutoOpen(false);
    markPopup(false);
    if (api?.ui?.closePopover) void api.ui.closePopover().catch(() => undefined);
    return () => { popupRequestRef.current += 1; };
  }, [api, tabId, url, loading, markPopup]);

  // 主窗口聚焦时按 Esc 也能关闭（常驻浮层不抢焦点，键盘事件仍落在主窗口）。
  React.useEffect(() => {
    if (!api?.ui?.closePopover) return;
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== "Escape" || !popupOpenRef.current) return;
      event.preventDefault();
      closePopup();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [api, closePopup]);

  // 进入新页面 / 页面加载完成后检测主语言；外语页面首次自动弹窗询问。
  React.useEffect(() => {
    const translation = api?.translation;
    const enabled = config?.enabled === true;
    const requestId = ++requestRef.current;
    if (!translation || !tabId || !isHttp(url) || loading || !enabled) {
      setState(null);
      if (!enabled && popupOpenRef.current) closePopup();
      return;
    }
    let cancelled = false;
    let timer = 0;
    setState((previous) => (previous && previous.url === url ? previous : null));
    const initialDelayMs = 650;
    const retryDelaysMs = [700, 1000, 1500, 2200, 3000, 4000, 5000];
    // 仅用于首屏异步渲染（骨架屏/“加载中”）后正文才出现的情况；静态页面最多只检测一次。
    const needsContentRetry = (next: TranslationPageState): boolean =>
      next.phase === "idle" || next.phase === "unsupported" || (next.phase === "same" && next.detection?.language === "und");
    const scheduleInspect = (delay: number, retry: number): void => {
      timer = window.setTimeout(() => {
        void translation.inspect({ tabId, url }).then((next) => {
          if (cancelled || requestId !== requestRef.current) return;
          commitState(next);
          if (next.phase === "available" && next.detection?.isForeign && config?.showPrompt && !config.silent) {
            const key = `${tabId}|${url}|${config.targetLanguage}`;
            if (!dismissedRef.current.has(key)) {
              dismissedRef.current.add(key);
              reopenAfterSettingsRef.current = false;
              // 这里 setState 尚未提交，iconRef.current 还是 null；交给下方 effect 在图标挂载后打开。
              setPendingAutoOpen(true);
            }
          } else if (needsContentRetry(next) && retry < retryDelaysMs.length) {
            scheduleInspect(retryDelaysMs[retry], retry + 1);
          }
        }).catch((error: unknown) => {
          if (!cancelled) console.warn("[translation] 页面语言检测失败", errorMessage(error));
        });
      }, delay);
    };
    scheduleInspect(initialDelayMs, 0);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [api, tabId, url, loading, config?.enabled, config?.showPrompt, config?.silent, config?.targetLanguage, openPopup, commitState]);

  // 浮层打开期间（询问 / 进度）以及主窗口侧翻译进行中：轻量同步状态，驱动图标高亮与恢复后的按钮。
  React.useEffect(() => {
    const translation = api?.translation;
    if (!translation || !tabId || !url) return;
    if (!popupOpen && state?.phase !== "translating") return;
    let cancelled = false;
    const timer = window.setInterval(() => {
      void translation.getState({ tabId }).then((next) => {
        if (cancelled || next.url !== url) return;
        commitState(next);
      }).catch(() => undefined);
    }, 240);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [api, tabId, url, popupOpen, state?.phase, commitState]);

  const pageState = state && state.url === url ? state : null;
  const foreign = Boolean(pageState?.detection?.isForeign);
  const phase = pageState?.phase ?? "idle";
  const visible = Boolean(
    api?.translation && config && tabId && url && !loading && config.enabled && isHttp(url) && foreign
      && phase !== "unsupported" && phase !== "same" && phase !== "detecting" && phase !== "idle",
  );
  // 静默模式只负责自动开始；页面上的状态仍全部收束在地址栏这个按钮，不另建悬浮层。
  React.useEffect(() => {
    const translation = api?.translation;
    if (!translation || !tabId || !url || !config?.enabled || !config.silent || loading) return;
    if (phase !== "available" || !foreign) return;
    const key = `${tabId}|${url}`;
    if (silentAttemptedRef.current.has(key)) return;
    silentAttemptedRef.current.add(key);
    let active = true;
    void translation.start({ tabId, url }).then((next) => {
      if (active && next.url === url) commitState(next);
    }).catch((error: unknown) => {
      if (active) console.warn("[translation] 静默翻译启动失败", errorMessage(error));
    });
    return () => { active = false; };
  }, [api, tabId, url, loading, config?.enabled, config?.silent, phase, foreign, commitState]);
  React.useEffect(() => {
    if (config?.silent) setPendingAutoOpen(false);
  }, [config?.silent]);
  // 首次自动询问：render 提交后 iconRef 已指向地址栏按钮，openPopup 才能量到真实锚点矩形。
  React.useEffect(() => {
    if (!pendingAutoOpen || !visible || config?.silent) return;
    setPendingAutoOpen(false);
    reopenAfterSettingsRef.current = false;
    void openPopup();
  }, [pendingAutoOpen, visible, openPopup, config?.silent]);
  if (!visible) return null;

  const active = popupOpen || phase === "translated";
  const progress = pageState?.progress ?? null;
  const counted = Boolean(progress && progress.total > 0 && progress.done > 0);
  const rawPercent = progress && progress.total > 0 ? Math.min(100, Math.max(0, Math.round((progress.done / progress.total) * 100))) : 0;
  let fillPercent: number | null = null;
  if (phase === "translated") fillPercent = 100;
  else if (phase === "translating") fillPercent = counted ? Math.max(1, rawPercent) : 12;
  else if (counted && (phase === "partial" || phase === "cancelled" || phase === "error")) fillPercent = Math.min(99, rawPercent);
  const pouring = phase === "translating";
  const completed = phase === "translated";
  const darkInk = completed || (fillPercent !== null && fillPercent >= 82);
  const label = pouring
    ? counted ? tr("translation.iconProgress", { percent: rawPercent }) : tr("translation.iconPreparing")
    : completed ? tr("translation.iconComplete") : tr("translation.iconAria");
  return (
    <span style={styles.wrap}>
      <button
        ref={iconRef}
        type="button"
        className={`icon-btn translation-trigger${pouring ? " is-translating" : ""}${completed ? " is-complete" : ""}`}
        style={{ ...styles.iconButton, ...(active ? styles.iconButtonActive : {}), ...(darkInk ? styles.iconButtonOnFill : {}) }}
        title={label}
        aria-label={label}
        aria-busy={pouring}
        data-translation-phase={phase}
        data-translation-progress={fillPercent === null ? undefined : fillPercent}
        aria-haspopup="dialog"
        aria-expanded={popupOpen}
        data-testid="translation-trigger"
        data-chrome-popover-trigger
        data-popover-trigger
        onClick={() => {
          if (popupOpenRef.current) {
            closePopup();
            return;
          }
          reopenAfterSettingsRef.current = false;
          void openPopup();
        }}
      >
        {fillPercent !== null ? <TranslationButtonWave percent={fillPercent} complete={completed} animating={pouring} /> : null}
        <span style={styles.translateGlyphPosition}><TranslateGlyph /></span>
      </button>
    </span>
  );
}

const styles: Record<string, React.CSSProperties> = {
  wrap: { position: "relative", display: "inline-flex", alignItems: "center", flex: "none" },
  iconButton: { width: 24, height: 24, display: "inline-flex", alignItems: "center", justifyContent: "center", borderRadius: 7, flex: "none", color: "var(--ls-accent, #c8763c)", transition: "background 140ms ease, color 140ms ease" },
  iconButtonActive: { background: "rgba(200,118,60,0.16)", color: BRAND.ochreHover },
  iconButtonOnFill: { color: "#21140c" },
  progressLayer: { position: "absolute", inset: 0, overflow: "hidden", borderRadius: "inherit", pointerEvents: "none" },
  progressSolid: { position: "absolute", inset: 0, background: "var(--ls-accent, #c8763c)" },
  progressBase: { position: "absolute", left: 0, right: 0, bottom: 0, background: "var(--ls-accent, #c8763c)", transition: "height 220ms linear" },
  translateGlyphPosition: { position: "relative", zIndex: 1 },
};

export default React.memo(TranslationPrompt);
