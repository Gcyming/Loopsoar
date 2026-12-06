/**
 * 设置页：**只显示分区列表**（对齐 PC 左侧导航的手机形态）。
 *
 * 为什么不再把所有控件堆在一页：手机上纵向滚动一屏只放 3–4 个开关，
 * 十来个设置项排下来要滑三四屏，用户找不到也不记得刚才改了什么。
 * 列表 → 详情 + 返回，是手机上唯一能"一眼看全 + 逐项专注"的结构。
 *
 * 分组列表里每行都带一句说明（PC 侧栏也是这么做的），
 * 因为"高级"「通用」这种标题本身不传达信息。
 */
import type { HealthInfo } from "../api/types.js";
import { Icon } from "../icons/index.js";
import type { SettingsHandle } from "../hooks/useSettings.js";
import { SETTINGS_SECTIONS, type SettingsSectionId } from "../state/settingsSections.js";
import type { ToolsApi } from "../api/toolsApi.js";
import type { WorkspaceSummary } from "../api/workspacesApi.js";

export interface SettingsPageProps {
  settings: SettingsHandle;
  toolsApi: ToolsApi;
  health: HealthInfo | null;
  workspaces: WorkspaceSummary[];
  onSelect: (id: SettingsSectionId) => void;
  /** 原生壳动作（搬到「关于」里的运维入口）；普通浏览器里是 null。 */
  native?: NativeActions | null;
}

/** 原生壳提供的能力；null = 没有原生壳（整块不渲染）。 */
export interface NativeActions {
  version: string;
  reloadUi: () => void;
  showLogs: () => void;
  restartEngine: () => void;
  wipeData: () => void;
  addWorkspace: () => void;
}

export function SettingsPage({ settings, health, workspaces, onSelect }: SettingsPageProps) {
  const llm = health?.llm;
  const draft = settings.draft;

  return (
    <div className="settings-page settings-index">
      <div className="settings-hero">
        <img className="settings-hero-logo" src="/icon-192.png" alt="" aria-hidden="true" />
        <div className="settings-hero-main">
          <div className="settings-hero-title">Loopsoar</div>
          <div className="settings-hero-sub">
            {llm?.configured ? `${llm.model || "已配置"} · ${llm.mode}` : "尚未配置模型"}
          </div>
        </div>
      </div>

      <ul className="settings-nav">
        {SETTINGS_SECTIONS.map((section) => (
          <li key={section.id}>
            <button type="button" className="settings-nav-item" onClick={() => onSelect(section.id)}>
              <span className="settings-nav-icon">
                <Icon name={section.icon} size={17} />
              </span>
              <span className="settings-nav-main">
                <span className="settings-nav-title">{section.title}</span>
                <span className="settings-nav-hint">{section.hint}</span>
              </span>
              {section.id === "workspace" ? (
                <span className="settings-nav-value">{workspaces.length}</span>
              ) : section.id === "model" ? (
                <span className="settings-nav-value">{llm?.configured ? "已配置" : "未配置"}</span>
              ) : section.id === "permissions" && draft ? (
                <span className="settings-nav-value">
                  {draft.write === "allow" ? "宽松" : draft.write === "deny" ? "严格" : "标准"}
                </span>
              ) : null}
            </button>
          </li>
        ))}
      </ul>

      <div className="settings-footnote">
        Loopsoar 移动端 {health?.version ?? ""} · 内核与本机工具链都在设备内运行
      </div>
    </div>
  );
}
