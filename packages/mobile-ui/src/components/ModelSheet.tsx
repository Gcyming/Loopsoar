/**
 * 输入框里的"模型"按钮打开的弹窗：换模型 + 调推理等级。
 *
 * 为什么要这个弹窗：之前点模型 chip 直接跳到「设置 · 模型与供应商」整页，
 * 用户想做的只是"换一个模型再问"，结果被迫走一遍配置流程，回来还得返回两次。
 * 这两件事（我能用哪些模型 / 我要用哪个）+（这一轮想让它想多深）本来就是一次决策，
 * 放一个弹窗里最省事。
 *
 * 弹窗只读 settings.draft，不改配置；"管理模型"才进设置页——
 * 选模型是高频动作，配置供应商是低频动作，不该共用入口。
 */
import { useMemo, useState } from "react";
import { Icon } from "../icons/index.js";
import { Portal } from "./Portal.js";
import { effortLabel, visibleEffortLevels } from "../state/thinking.js";
import type { ProviderConfig, ProviderModel } from "../api/types.js";

export interface ModelSheetProps {
  providers: ProviderConfig[];
  activeProviderId?: string;
  model: string;
  /** 当前推理等级（空串 = 不思考）。 */
  effort: string;
  onSelectModel: (providerId: string, modelId: string) => void;
  onEffortChange: (effort: string) => void;
  onManage: () => void;
  onClose: () => void;
  /** 保存中：切换后宿主还在落盘，禁用避免连点。 */
  busy?: boolean;
}

interface Row {
  provider: ProviderConfig;
  model: ProviderModel;
}

export function ModelSheet(props: ModelSheetProps) {
  const { providers, activeProviderId, model, effort, onSelectModel, onEffortChange, onManage, onClose, busy } = props;
  const [tab, setTab] = useState<string>(activeProviderId ?? providers[0]?.id ?? "");

  const rows: Row[] = useMemo(() => {
    const all: Row[] = [];
    for (const provider of providers) {
      for (const item of provider.models) all.push({ provider, model: item });
    }
    return all;
  }, [providers]);

  /** 当前选中的模型对象：决定"支持哪些思考档位"。 */
  const current = rows.find((row) => row.provider.id === activeProviderId && row.model.id === model);
  const thinkingOn = current?.model.thinking === true;
  /** 支持的档位 + 永远允许的「默认」（规则见 state/thinking.ts）。 */
  const levels = useMemo(() => visibleEffortLevels(current?.model), [current]);

  const grouped = useMemo(() => {
    if (!tab) return rows;
    return rows.filter((row) => row.provider.id === tab);
  }, [rows, tab]);

  return (
    <Portal>
    <div className="sheet-backdrop" onClick={onClose} role="presentation">
      <div className="sheet model-sheet" onClick={(event) => event.stopPropagation()} role="dialog" aria-modal="true">
        <div className="sheet-grip" aria-hidden="true" />
        <div className="sheet-head">
          <span className="sheet-title">选择模型</span>
          <button type="button" className="sheet-close" onClick={onClose} aria-label="关闭">
            <Icon name="close" size={16} />
          </button>
        </div>

        {providers.length === 0 ? (
          <div className="sheet-empty">
            <Icon name="plug" size={26} />
            <div className="sheet-empty-title">还没有供应商</div>
            <div className="sheet-empty-sub">先添加一家，填 Base URL 与 Key，再拉模型列表。</div>
            <button type="button" className="settings-btn settings-btn-primary" onClick={onManage}>
              去添加
            </button>
          </div>
        ) : (
          <>
            {providers.length > 1 ? (
              <div className="sheet-tabs">
                {providers.map((provider) => (
                  <button
                    key={provider.id}
                    type="button"
                    className={"sheet-tab" + (provider.id === tab ? " is-on" : "")}
                    onClick={() => setTab(provider.id)}
                  >
                    {provider.name}
                  </button>
                ))}
              </div>
            ) : null}

            <ul className="sheet-models">
              {grouped.map((row) => {
                const on = row.provider.id === activeProviderId && row.model.id === model;
                return (
                  <li key={row.provider.id + "/" + row.model.id}>
                    <button
                      type="button"
                      className={"sheet-model" + (on ? " is-on" : "")}
                      disabled={busy}
                      onClick={() => onSelectModel(row.provider.id, row.model.id)}
                    >
                      <span className="sheet-model-name">{row.model.id}</span>
                      <span className="sheet-model-provider">{row.provider.name}</span>
                      <span className={"sheet-radio" + (on ? " is-on" : "")}>
                        {on ? <Icon name="check" size={12} /> : null}
                      </span>
                    </button>
                  </li>
                );
              })}
            </ul>

            <div className="sheet-section">
              <div className="sheet-section-label">思考深度</div>
              <div className={"sheet-levels" + (levels.length <= 2 ? " is-tight" : "")}>
                {levels.map((item) => (
                  <button
                    key={item.value || "default"}
                    type="button"
                    className={"sheet-level" + ((effort || "") === item.value ? " is-on" : "")}
                    aria-pressed={(effort || "") === item.value}
                    onClick={() => onEffortChange(item.value)}
                  >
                    {effortLabel(item.value)}
                  </button>
                ))}
              </div>
              {thinkingOn ? null : (
                <div className="sheet-hint">当前模型未开启"支持思考"，只能按默认发送。可在「管理模型」里打开。</div>
              )}
            </div>
          </>
        )}

        {/*
          选完模型**不自动关**：换模型与调档位通常是一串连续动作，
          一点就收会逼着用户再点开一次。只在底部给一个明确的「完成」。
        */}
        <div className="sheet-actions">
          <button type="button" className="sheet-done" onClick={onClose}>
            完成
          </button>
          <button type="button" className="sheet-manage" onClick={onManage}>
            管理模型与供应商
            <Icon name="next" size={14} />
          </button>
        </div>
      </div>
    </div>
    </Portal>
  );
}
