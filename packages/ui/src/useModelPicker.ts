/**
 * 模型选择器的状态所有权（从 App 拆出）。
 *
 * 负责：菜单开合、跨供应商模型清单预载、切换模型、当前模型的推理档位。
 * 切换失败只提示，不抛出；供应商配置的持久化仍由 api.settings 负责。
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { buildModelGroups, type ModelGroup } from "./modelGroups.js";
import type { AgentSummary, LoopsoarAPI, ProviderStatus } from "./types.js";

export type EffortStatus = "loading" | "ready" | "unsupported" | "error";

export interface UseModelPickerOptions {
  api: LoopsoarAPI | null;
  /** 当前档位与它的写入器：执行者变了要收敛掉不成立的旧值。 */
  reasoningEffort?: string;
  setReasoningEffort?: (value: string) => void;
  provider: ProviderStatus | null;
  /** 智能体列表：档位选项跟执行者走（CLI 用该家白名单）。 */
  agents?: AgentSummary[];
  setProvider: (provider: ProviderStatus) => void;
  setNotice: (notice: string) => void;
  openSettings: (tab?: string) => void;
}

export function useModelPicker({ api, provider, setProvider, setNotice, openSettings, agents = [], reasoningEffort = "", setReasoningEffort }: UseModelPickerOptions) {
  const [modelMenuOpen, setModelMenuOpen] = useState(false);
  const [modelGroups, setModelGroups] = useState<ModelGroup[] | null>(null);
  // 外部执行者不要求另外配置内置供应商；否则只有 CLI 的机器点模型胶囊会被送进供应商设置。
  const externalAgent = agents.find((a) => a.isDefault && a.cliKind) ?? null;
  const loadingRef = useRef(false);
  const reloadQueuedRef = useRef(false);

  const loadGroups = useCallback((): void => {
    if (!api) return;
    // 并发刷新只保留一次尾部请求：供应商保存事件/窗口聚焦/打开菜单可能同时触发，
    // 旧实现会在 loadingRef 为 true 时直接丢弃后到的刷新，列表就停在旧配置上。
    const run = (): void => {
      if (loadingRef.current) {
        reloadQueuedRef.current = true;
        return;
      }
      loadingRef.current = true;
      void api.settings
        .listProviders()
        .then((result) => setModelGroups(buildModelGroups(result.items, result.activeId)))
        .catch(() => setModelGroups([]))
        .finally(() => {
          loadingRef.current = false;
          if (reloadQueuedRef.current) {
            reloadQueuedRef.current = false;
            run();
          }
        });
    };
    run();
  }, [api]);

  // 新标签页 Vibecoding 的模型胶囊要立刻能展开：启动后预载一次跨供应商模型清单（离线、只读本地）。
  useEffect(() => {
    if (!api || modelGroups !== null) return;
    loadGroups();
  }, [api, loadGroups, modelGroups]);

  // 供应商保存后主动刷新模型清单；窗口重新聚焦时做一次懒刷新。
  // 不再在打开菜单时清空旧列表：先展示已有模型，后台拿到最新清单再替换，避免每次打开都闪加载态。
  useEffect(() => {
    if (!api || typeof window === "undefined") return;
    const refresh = (): void => loadGroups();
    const onVisibility = (): void => {
      if (document.visibilityState === "visible") loadGroups();
    };
    window.addEventListener("loopsoar:providers-changed", refresh);
    window.addEventListener("focus", refresh);
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      window.removeEventListener("loopsoar:providers-changed", refresh);
      window.removeEventListener("focus", refresh);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [api, loadGroups]);

  const openModelMenu = useCallback((): void => {
    if (!api || (!externalAgent?.cliKind && !provider?.configured)) {
      openSettings("providers");
      return;
    }
    if (modelMenuOpen) {
      setModelMenuOpen(false);
      return;
    }
    setModelMenuOpen(true);
    // 打开时后台刷新最新清单；保留旧清单做 stale-while-revalidate，避免「点了先空白再加载」。
    loadGroups();
  }, [api, externalAgent?.cliKind, loadGroups, modelMenuOpen, openSettings, provider]);

  const chooseModel = useCallback(
    (modelId: string, providerId: string): void => {
      if (!api) return;
      const group = modelGroups?.find((item) => item.providerId === providerId);
      if (!group) return;
      void (async () => {
        if (!group.active) await api.settings.setActiveProvider({ id: providerId });
        await api.settings.setProvider({ provider: group.provider, baseUrl: group.baseUrl, model: modelId });
        const nextProvider = await api.settings.getProvider();
        setProvider(nextProvider);
        const list = await api.settings.listProviders().catch(() => null);
        if (list) setModelGroups(buildModelGroups(list.items, list.activeId));
        setNotice(`已切换到 ${group.provider} · ${modelId}`);
      })().catch((err: unknown) => setNotice(`切换模型失败：${err instanceof Error ? err.message : String(err)}`));
    },
    [api, modelGroups, setNotice, setProvider],
  );

  /**
   * 推理档位**跟着执行者走**（这是用户要的「切换供应方要自动跟进上游的档位」）：
   *   · 外部 CLI：只使用该执行者当前模型实际声明的档位，探测中/失败时不摆出可点击的假选项；
   *   · 内置：用当前模型在供应商里声明的 thinkingEfforts；没声明时给三档兜底。
   * 返回空数组 = 这家不支持档位，UI 应当**隐藏**选择器而不是给一个点了没用的按钮。
   */
  /**
   * 外部 CLI 的档位来自**它自己的 ACP configOptions**（按当前模型问一次）。
   *
   * 之前用一张全局白名单，于是 opencode 永远显示空（它的档位随模型变）——
   * 用户看到的就是「无论选什么都全是 off」。实测：同一个会话切成 deepseek-v4.1-flash-free
   * 才有 effort(low/high/max/default)，big-pickle 则没有。
   */
  const [effortReload, setEffortReload] = useState(0);
  const [cliEffortState, setCliEffortState] = useState<{
    key: string;
    status: EffortStatus;
    options: string[];
    error?: string;
  }>({ key: "", status: "loading", options: [] });
  const effortRequestKey = externalAgent?.cliKind
    ? JSON.stringify([externalAgent.id, externalAgent.cliKind, externalAgent.cliBin ?? "", externalAgent.cliModel ?? "", effortReload])
    : "";
  useEffect(() => {
    if (!api || !externalAgent?.cliKind) {
      setCliEffortState({ key: "", status: "loading", options: [] });
      return;
    }
    const key = effortRequestKey;
    let alive = true;
    setCliEffortState({ key, status: "loading", options: [] });
    void api.agents
      .cliEfforts({
        kind: externalAgent.cliKind,
        ...(externalAgent.cliBin ? { bin: externalAgent.cliBin } : {}),
        ...(externalAgent.cliModel ? { model: externalAgent.cliModel } : {}),
      })
      .then((result) => {
        if (!alive) return;
        if (!result.ok) {
          const detail = result.error ?? result.note ?? "";
          setCliEffortState({ key, status: "error", options: [], error: detail });
          return;
        }
        const options = Array.from(new Set(result.options.filter((v: string): v is string => typeof v === "string" && Boolean(v.trim()))));
        setCliEffortState({ key, status: options.length > 0 ? "ready" : "unsupported", options });
      })
      .catch((err: unknown) => {
        if (alive) setCliEffortState({ key, status: "error", options: [], error: err instanceof Error ? err.message : String(err) });
      });
    return () => {
      alive = false;
    };
  }, [api, effortRequestKey, externalAgent?.cliKind, externalAgent?.cliBin, externalAgent?.cliModel]);

  const effortOptions = useMemo(() => {
    if (externalAgent?.cliKind) return cliEffortState.key === effortRequestKey && cliEffortState.status === "ready" ? cliEffortState.options : [];
    const spec = provider?.models?.find((m) => m.id === provider.model);
    return spec?.thinkingEfforts && spec.thinkingEfforts.length > 0 ? spec.thinkingEfforts : ["low", "medium", "high"];
  }, [cliEffortState, effortRequestKey, externalAgent, provider]);

  const effortStatus: EffortStatus = externalAgent?.cliKind
    ? (cliEffortState.key === effortRequestKey ? cliEffortState.status : "loading")
    : "ready";
  const effortError = externalAgent?.cliKind && cliEffortState.key === effortRequestKey
    ? cliEffortState.error ?? ""
    : "";
  const retryEffort = useCallback((): void => setEffortReload((n) => n + 1), []);

  /**
   * 推理档位取值收敛在「生效值」上，不再直接清空用户的选择：
   *  · 搜索 / Vibecoding 两个模式共用同一份选择（用户 m06280 ⑤ 要求互通继承）；
   *  · 执行者/模型的探测是异步的，瞬时选项列表可能为空——直接清零会把合法档位丢掉，
   *    切回原模型/原模式就继承不回来；
   *  · 不支持的档位不进入请求参数（发给 useChatActions 的是 effectiveReasoningEffort）。
   */
  const effectiveReasoningEffort =
    reasoningEffort && effortOptions.includes(reasoningEffort) ? reasoningEffort : "";

  // 档位名直接用模型声明的值（low / medium / high / max …），关闭态显示 off。
  const effortLabel = useCallback((value: string): string => (value ? value : "off"), []);

  return {
    modelMenuOpen,
    setModelMenuOpen,
    modelGroups,
    openModelMenu,
    chooseModel,
    effortOptions,
    effortLabel,
    effectiveReasoningEffort,
    effortStatus,
    effortError,
    retryEffort,
  };
}
