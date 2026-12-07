/**
 * 模型页 = **供应商列表**（不再有内置目录、不再有演示）。
 *
 * 为什么把所有"程序自带"的东西删掉：内置清单必然过期，演示模型在真机上毫无意义，
 * 两者混在一起只会让人分不清"哪些是我配的、哪些是程序自带却用不了的"。
 * 现在空就是空——只有一个「添加 API 供应商」和一个刷新。
 *
 * 列表项显示供应商名 + Base URL + 模型数 + 当前标记；点进去是那一家的设置页。
 * 行内不画箭头（用户明确要求全应用禁止这类提示），整行可点用形状表达。
 */
import { useState } from "react";
import type { HealthInfo } from "../api/types.js";
import { Icon } from "../icons/index.js";
import type { SettingsHandle } from "../hooks/useSettings.js";

export interface ModelPageProps {
  settings: SettingsHandle;
  health: HealthInfo | null;
  /** 添加供应商：进「新建供应商」表单。 */
  onAddProvider: () => void;
  /** 点某一家：进它的设置页。 */
  onOpenProvider: (providerId: string) => void;
  /** 下拉刷新（重新读设置，不做网络请求）。 */
  onRefresh: () => void;
  /** 删除某一家供应商（连同它的模型与 Key）。 */
  onDeleteProvider: (providerId: string) => void;
}

export function ModelPage({ settings, health, onAddProvider, onOpenProvider, onRefresh, onDeleteProvider }: ModelPageProps) {
  const providers = settings.draft?.providers ?? [];
  const active = settings.draft?.activeProviderId;
  const [confirmId, setConfirmId] = useState<string | null>(null);

  return (
    <div className="settings-page model-page">
      <div className="model-toolbar">
        <button type="button" className="model-add-btn" onClick={onAddProvider}>
          <Icon name="plus" size={16} />
          添加 API 供应商
        </button>
        <button type="button" className="model-icon-btn" onClick={onRefresh} aria-label="刷新">
          <Icon name="refresh" size={17} className={settings.loading ? "spin" : ""} />
        </button>
      </div>

      {settings.error ? (
        <div className="settings-err" onClick={settings.clearNotice}>
          {settings.error}
        </div>
      ) : null}

      {providers.length === 0 ? (
        <div className="model-empty">
          <Icon name="plug" size={30} />
          <div className="model-empty-title">还没有供应商</div>
          <div className="model-empty-sub">
            点上方「添加 API 供应商」，填 Base URL 与 Key，再拉一次模型列表即可开始。
          </div>
        </div>
      ) : (
        <ul className="model-list">
          {providers.map((provider) => {
            const isActive = provider.id === active;
            const currentModel = isActive ? settings.draft?.model ?? "" : "";
            return (
              <li key={provider.id} className="provider-row">
                <button
                  type="button"
                  className={"model-item provider-item" + (isActive ? " model-item-active" : "")}
                  onClick={() => onOpenProvider(provider.id)}
                >
                  <span className="model-item-main">
                    <span className="model-item-name">{provider.name}</span>
                    <span className="model-item-note">
                      {[currentModel || null, `${provider.models.length} 个模型`, provider.baseUrl]
                        .filter(Boolean)
                        .join(" · ")}
                    </span>
                  </span>
                  {isActive ? <Icon name="check" size={15} className="text-ember" /> : null}
                </button>
                <button
                  type="button"
                  className="provider-delete"
                  aria-label={`删除供应商 ${provider.name}`}
                  onClick={() => setConfirmId(provider.id)}
                >
                  <Icon name="trash" size={15} />
                </button>
              </li>
            );
          })}
        </ul>
      )}

      {confirmId ? (
        <div className="sheet-backdrop" onClick={() => setConfirmId(null)}>
          <div className="sheet" onClick={(event) => event.stopPropagation()}>
            <div className="sheet-title">删除「{providers.find((p) => p.id === confirmId)?.name}」？</div>
            <div className="sheet-hint">
              它的 API Key 与模型配置会一并删除，无法恢复。正在使用它的话，需要先切到别的供应商。
            </div>
            <button
              type="button"
              className="sheet-item sheet-item-danger"
              onClick={() => {
                const id = confirmId;
                setConfirmId(null);
                onDeleteProvider(id);
              }}
            >
              删除
            </button>
            <button type="button" className="sheet-cancel" onClick={() => setConfirmId(null)}>
              取消
            </button>
          </div>
        </div>
      ) : null}

      {health?.llm?.configured === false && providers.length > 0 ? (
        <div className="settings-muted">还没有选中模型：进入某一家，点一个模型即可生效。</div>
      ) : null}
    </div>
  );
}
