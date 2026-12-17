/**
 * 浏览器区起始面 / 新标签页 / Vibecoding 会话页。
 *
 * 状态（互斥）：
 *   · loading / error：原生 WebContentsView 加载中/失败时由宿主隐藏，本组件接管显示加载页、分类错误页；
 *   · ntp（新建标签页）：品牌 + 搜索/Vibecoding 拨片 + 输入区；搜索模式按用户设置的引擎搜索，
 *     Vibecoding 模式输入 prompt + 模型选择，发送后切到会话页；
 *   · chat（Vibecoding 会话）：复用 MessageList 展示当前会话消息，底部输入框（发送栏从中间平滑下移）。
 *
 * 纯展示 + 局部交互；搜索/发送/模型选择/停止等动作全部由 App 注入（本组件不持有会话状态）。
 *
 * 结构：StartPage（壳/加载/错误）→ StartPageNewTab（新标签页）/ StartPageChat（会话页）；
 * 共用输入控制条在 VibeControls.tsx，样式与 props 分别在 startPageStyles.ts / startPageTypes.ts。
 */

import * as React from "react";
import { Icon } from "./Icon.js";
import { useT } from "./i18n.js";
import { classifyLoadFailure, type BrowserFailureKind } from "./browserFailure.js";
import { hostOf } from "./startPageModel.js";
import { styles } from "./startPageStyles.js";
import NewTabPage from "./StartPageNewTab.js";
import VibeChatView from "./StartPageChat.js";
import type { StartPageProps } from "./startPageTypes.js";

export type { StartPageProps } from "./startPageTypes.js";

const FAILURE_VIEW: Record<BrowserFailureKind, { icon: string; titleKey: string; descKey: string }> = {
  offline: { icon: "offline", titleKey: "browser.error.offline.title", descKey: "browser.error.offline.desc" },
  dns: { icon: "globe", titleKey: "browser.error.dns.title", descKey: "browser.error.dns.desc" },
  refused: { icon: "link-off", titleKey: "browser.error.refused.title", descKey: "browser.error.refused.desc" },
  timeout: { icon: "clock", titleKey: "browser.error.timeout.title", descKey: "browser.error.timeout.desc" },
  ssl: { icon: "lock", titleKey: "browser.error.ssl.title", descKey: "browser.error.ssl.desc" },
  blocked: { icon: "shield-off", titleKey: "browser.error.blocked.title", descKey: "browser.error.blocked.desc" },
  generic: { icon: "warning", titleKey: "browser.error.generic.title", descKey: "browser.error.generic.desc" },
};

export default function StartPage(props: StartPageProps): React.JSX.Element {
  const tr = useT();
  const { currentUrl, loading, failure, onRetry, onBack, searchEngine } = props;
  const kind = failure ? classifyLoadFailure(failure) : null;
  const view = kind ? FAILURE_VIEW[kind] : null;

  /**
   * 哪个标签刚在本页发起了 Vibecoding 首条消息。会话页不再用局部 mode 状态：
   * 同一组件在标签间复用，局部状态会串到别的标签；按标签 id 记 + messages 派生即可。
   */
  const [chatStartedTabId, setChatStartedTabId] = React.useState<string | null>(null);
  const tabMode = props.tabMode;
  const setTabMode = props.onTabModeChange;
  /** 回调随 activeTabId 变化；令牌 effect 只认 resetToken，避免切标签时误触发复位。 */
  const setTabModeRef = React.useRef(setTabMode);
  setTabModeRef.current = setTabMode;
  const [draft, setDraft] = React.useState("");
  const activeTabKey = props.activeTabId ?? "";
  const showChat =
    tabMode === "vibe" && (props.messages.length > 0 || chatStartedTabId === activeTabKey);

  // 新标签页：回到「搜索」初始页（用户 m07920：新建标签页 = 新会话 = 搜索页）。
  React.useLayoutEffect(() => {
    if (props.resetToken === undefined) return;
    setChatStartedTabId(null);
    setTabModeRef.current("search");
    setDraft("");
  }, [props.resetToken]);

  // 新建会话（不新建标签页）：只回初始页，保留当前搜索/Vibecoding 模式（用户 m08041：点新建会话不应跳搜索）。
  React.useLayoutEffect(() => {
    if (props.sessionResetToken === undefined) return;
    setChatStartedTabId(null);
    setDraft("");
  }, [props.sessionResetToken]);

  /** 选择附件后插入草稿：与新标签页/会话页共用同一份 draft。 */
  const attachFile = (): void => {
    void props.onPickAttachment()
      .then((path) => {
        if (!path) return;
        const inserted = tr("composer.insertAttachment", { path });
        setDraft((prev) => (prev ? `${prev}\n${inserted}` : inserted));
      })
      .catch(() => undefined);
  };

  const submitSearch = (): void => {
    const text = draft.trim();
    if (!text) return;
    setDraft("");
    props.onSubmitSearch(text);
  };

  const submitVibe = (): void => {
    const text = draft.trim();
    if (!text) return;
    setDraft("");
    setChatStartedTabId(activeTabKey);
    props.onStartVibe(text);
  };

  return (
    <section style={{ ...styles.browserPane, ...(props.hidden ? { visibility: "hidden" as const } : {}) }}>
      {tabMode !== "vibe" && failure && view ? (
        <div style={styles.statePane} data-browser-state="error" data-browser-error={kind}>
          <div style={styles.errorIconWrap}>
            <Icon name={view.icon} size={46} style={styles.errorIcon} />
          </div>
          <div style={styles.errorTitle}>{tr(view.titleKey)}</div>
          <div style={styles.errorDesc}>{tr(view.descKey)}</div>
          <div style={styles.errorTarget} title={failure.url}>
            {failure.url || tr("browser.error.unknownTarget")}
          </div>
          <div style={styles.errorCode}>{tr("browser.error.code", { code: failure.code, description: failure.description || "ERR_FAILED" })}</div>
          <div style={styles.errorActions}>
            <button type="button" className="btn-ghost" style={styles.primaryBtn} onClick={onRetry}>
              <Icon name="reload" size={14} style={styles.btnIcon} />
              {tr("browser.error.retry")}
            </button>
            {onBack ? (
              <button type="button" className="btn-ghost" style={styles.secondaryBtn} onClick={onBack}>
                {tr("browser.error.back")}
              </button>
            ) : null}
          </div>
          <div style={styles.errorHint}>{tr("browser.error.hint")}</div>
        </div>
      ) : tabMode !== "vibe" && loading ? (
        <div style={styles.statePane} data-browser-state="loading">
          <div style={styles.loadingLogoWrap} aria-hidden="true">
            <span className="browser-loading-spinner" />
          </div>
          <div style={styles.loadingTitle}>{tr("browser.loading.title")}</div>
          <div style={styles.loadingTarget} title={currentUrl}>{hostOf(currentUrl)}</div>
          <div className="browser-loading-bar" style={styles.loadingBar}>
            <span style={styles.loadingBarFill} />
          </div>
          <div style={styles.loadingHint}>{tr("browser.loading.hint")}</div>
        </div>
      ) : showChat ? (
        <VibeChatView
          {...props}
          onAttach={attachFile}
          draft={draft}
          onDraftChange={setDraft}
          onSend={(): void => {
            const text = draft.trim();
            if (!text) return;
            setDraft("");
            props.onSendMessage(text);
          }}
        />
      ) : (
        <NewTabPage
          {...props}
          onAttach={attachFile}
          tabMode={tabMode}
          onTabModeChange={setTabMode}
          draft={draft}
          onDraftChange={setDraft}
          onSubmitSearch={submitSearch}
          onSubmitVibe={submitVibe}
          searchEngine={searchEngine}
        />
      )}
    </section>
  );
}
