/**
 * App.tsx 形态相关的小副作用 hooks（从 UI 组合根抽出，保持行数预算）：
 *   · useNoticeAutoDismiss：提示定时消失 + 主窗口透明 toast 子窗口；
 *   · useComposerSqueeze：挤压检测（内容自然宽度 vs 可用宽度，<92% 触发图标化）；
 *   · useProviderFocusRefresh：窗口回焦 / providers-changed 时刷新模型 chip 与模型列表；
 *   · useAskResponder：回答/取消 ask_user 弹窗（先出队再回填，失败只提示不阻塞界面）。
 */
import { useCallback, useEffect, type Dispatch, type RefObject, type SetStateAction } from "react";
import type { AskUserReply, AskUserRequest, LoopsoarAPI, ProviderStatus } from "./types.js";
import { toAskRespondPayload } from "./askTypes.js";
import { getLanguage, t } from "./i18n.js";

export function useNoticeAutoDismiss(
  notice: string,
  setNotice: Dispatch<SetStateAction<string>>,
  miniWindow: boolean,
  api: LoopsoarAPI | null,
): void {
  // 提示自动消失：成功 4.5s、失败/中断 8s；避免每条提示都要手动点掉
  useEffect(() => {
    if (!notice) return;
    const sticky = /(失败|错误|无法|中断)/.test(notice);
    // 主窗口：提示交给壳层的透明子窗口（永远压在网页之上、下方居中）。
    if (!miniWindow && api) void api.ui.toast({ text: String(notice ?? "").slice(0, 300), sticky }).catch(() => undefined);
    const timer = window.setTimeout(() => setNotice(""), sticky ? 8000 : 4500);
    return () => window.clearTimeout(timer);
  }, [notice, miniWindow, api, setNotice]);
}

export function useComposerSqueeze(opts: {
  boxRef: RefObject<HTMLDivElement | null>;
  ghostRef: RefObject<HTMLDivElement | null>;
  deps: readonly unknown[];
  setSqueezeRatio: Dispatch<SetStateAction<number>>;
  setCompactUi: Dispatch<SetStateAction<boolean>>;
}): void {
  const { boxRef, ghostRef, deps, setSqueezeRatio, setCompactUi } = opts;
  // 挤压检测：只量当前控件文案的自然宽度；一旦超出可用宽度就收为图标，避免裁字或溢出。
  useEffect(() => {
    const box = boxRef.current;
    const ghost = ghostRef.current;
    if (!box || !ghost) return;
    const measure = (): void => {
      const needed = ghost.scrollWidth;
      const boxStyle = window.getComputedStyle(box);
      const available = box.clientWidth - (Number.parseFloat(boxStyle.paddingLeft) || 0) - (Number.parseFloat(boxStyle.paddingRight) || 0);
      if (needed <= 0 || available <= 0) return;
      const ratio = Math.max(0, Math.min(1, available / needed));
      setSqueezeRatio(ratio);
      setCompactUi(ratio < 0.998);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(box);
    observer.observe(ghost);
    return () => observer.disconnect();
  }, deps);
}

export function useProviderFocusRefresh(
  api: LoopsoarAPI | null,
  setProvider: Dispatch<SetStateAction<ProviderStatus | null>>,
): void {
  // 供应商/模型变更同步：设置页保存后刷新模型 chip 与模型列表
  useEffect(() => {
    if (!api) return;
    const refresh = (): void => {
      void api.settings.getProvider().then(setProvider).catch(() => {});
    };
    window.addEventListener("loopsoar:providers-changed", refresh);
    window.addEventListener("focus", refresh);
    return () => {
      window.removeEventListener("loopsoar:providers-changed", refresh);
      window.removeEventListener("focus", refresh);
    };
  }, [api, setProvider]);
}

/** 主题变量变化时同步四角遮罩窗口的底色，避免网页透明处露出旧色。 */
export function useCornerColorSync(api: LoopsoarAPI | null): void {
  useEffect(() => {
    if (!api) return;
    const sendCornerColor = (): void => {
      const raw = getComputedStyle(document.documentElement).getPropertyValue("--ls-surface-raised").trim();
      const color = /^#[0-9a-fA-F]{6}$/.test(raw) ? raw : "#17191e";
      void api.browser.setCornerColor({ color }).catch(() => undefined);
    };
    sendCornerColor();
    const observer = new MutationObserver(sendCornerColor);
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
    return () => observer.disconnect();
  }, [api]);
}

/** 网页凭据提示由主进程转发到受信渲染层，再由这里打开应用内密码库页。 */
export function usePasswordManagerEntry(
  api: LoopsoarAPI | null,
  openChromePage: (kind: "passwords") => void,
): void {
  useEffect(() => {
    if (!api) return undefined;
    try {
      return api.on("credentials:openManager", () => openChromePage("passwords"));
    } catch {
      return undefined;
    }
  }, [api, openChromePage]);
}

export function useAskResponder(
  api: LoopsoarAPI | null,
  activeAsk: AskUserRequest | null,
  setAskQueue: Dispatch<SetStateAction<AskUserRequest[]>>,
  setNotice: Dispatch<SetStateAction<string>>,
): (reply: AskUserReply | null) => void {
  return useCallback((reply: AskUserReply | null): void => {
    const request = activeAsk;
    if (!request) return;
    setAskQueue((prev) => prev.filter((item) => item.requestId !== request.requestId));
    if (!api?.ask) {
      setNotice("未在 Electron shell 中运行，回答无法送达");
      return;
    }
    const payload = reply === null
      ? { requestId: request.requestId, cancelled: true }
      : toAskRespondPayload(request.requestId, reply);
    void api.ask
      .respond(payload)
      .then((result) => {
        // received=false：问题已过期 / 会话已终止（shell 侧按取消结算了）
        if (!result?.received) setNotice(t(getLanguage(), "app.answerUndelivered"));
      })
      .catch((err: unknown) => setNotice(`${t(getLanguage(), "app.answerFailed")}${err instanceof Error ? err.message : String(err)}`));
  }, [api, activeAsk, setAskQueue, setNotice]);
}
