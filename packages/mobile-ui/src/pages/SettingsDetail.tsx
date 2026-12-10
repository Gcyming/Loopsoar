/**
 * 设置详情页：一个分区一屏，顶部由 AppShell 提供返回键。
 *
 * 每个分区只放**属于它自己**的控件：
 *   · 权限 —— 四类操作边界 + 高风险二次确认；
 *   · 通用 —— 搜索引擎、上下文/输出/压缩、小芽；
 *   · 浏览器 —— 形态、脚本、第三方资源、清历史；
 *   · 工作区 —— 目录清单与数据位置；
 *   · 关于 —— 版本、工具清单。
 * 「模型与供应商」不走这里（它有自己的列表页），由 App 直接跳到 ModelPage。
 */
import { useCallback, useState } from "react";
import type { ToolsApi } from "../api/toolsApi.js";
import type { McpApi } from "../api/mcpApi.js";
import type { MemoryApi } from "../api/memoryApi.js";
import type { ContentApi } from "../api/contentApi.js";
import { McpPage } from "./McpPage.js";
import { MemoryPage } from "./MemoryPage.js";
import { LoopPage } from "./LoopPage.js";
import { SchedulesPage } from "./SchedulesPage.js";
import type { SchedulesApi } from "../api/schedulesApi.js";
import type { LoopApi } from "../api/loopApi.js";
import { SkillsPage } from "./SkillsPage.js";
import { RulesPage } from "./RulesPage.js";
import { ExtensionsPage } from "./ExtensionsPage.js";
import type { WorkspaceSummary } from "../api/workspacesApi.js";
import { PERMISSION_KEYS } from "../api/settingsApi.js";
import type { HealthInfo, PermissionDecision, PermissionKey, ToolInfo } from "../api/types.js";
import { Segmented, type SegmentedOption } from "../components/Segmented.js";
import { Icon } from "../icons/index.js";
import type { SettingsHandle } from "../hooks/useSettings.js";
import type { SettingsSectionId } from "../state/settingsSections.js";

const DECISION_OPTIONS: SegmentedOption<PermissionDecision>[] = [
  { value: "allow", label: "允许" },
  { value: "confirm", label: "需确认" },
  { value: "deny", label: "禁止" },
];

const PERMISSION_LABELS: Record<PermissionKey, string> = {
  read: "读取文件",
  write: "写入文件",
  terminal: "终端执行",
  network: "网络访问",
};

/**
 * 搜索引擎选项必须与宿主**真正实现**的一致。
 *
 * 之前面板里有 Google，但宿主把它静默改写成 Bing——用户选了一个、实际跑另一个。
 * Google 在本机 DNS 环境下不可达（被解析到无关 IP），所以这里不提供：
 * 摆一个选了就坏掉的选项，比不提供更糟。
 */
const SEARCH_OPTIONS: SegmentedOption<"bing" | "baidu" | "duckduckgo">[] = [
  { value: "bing", label: "Bing" },
  { value: "baidu", label: "百度" },
  { value: "duckduckgo", label: "DuckDuckGo" },
];

export interface BrowserPrefs {
  mode: "normal" | "capsule";
  onChangeMode: (mode: "normal" | "capsule") => void;
  javaScriptEnabled: boolean;
  onToggleJavaScript: () => void;
  blockThirdParty: boolean;
  onToggleBlockThirdParty: () => void;
  onClearHistory: () => void;
}

export interface SettingsDetailProps {
  section: Exclude<SettingsSectionId, "model">;
  settings: SettingsHandle;
  toolsApi: ToolsApi;
  health: HealthInfo | null;
  workspaces: WorkspaceSummary[];
  browserPrefs: BrowserPrefs;
  /** 原生壳动作（关于页的运维入口）；null = 浏览器里预览。 */
  native?: NativeActions | null;
  /** MCP 管理（mcp 分区用）。 */
  mcpApi: McpApi;
  /** 记忆管理（memory 分区用）。 */
  memoryApi: MemoryApi;
  /** 执行循环（loop 分区用）。 */
  loopApi: LoopApi;
  /** 定时任务（schedules 分区用）。 */
  schedulesApi: SchedulesApi;
  /** 打开某个会话（定时任务"打开结果"用）。 */
  onOpenSession?: (sessionId: string) => void;
  /** 技能 / 规则 / 扩展（skills、rules、extensions 分区用）。 */
  contentApi: ContentApi;
  /** 从设备文件导入（原生选择器 → 宿主落盘）；缺省时页面不显示导入按钮。 */
  importContent?: (kind: "skill" | "rule" | "extension" | "memory") => Promise<void>;
  importing?: boolean;
  /** 顶部轻提示（保存/连接成功等）。 */
  onNotice?: (text: string) => void;
}

export interface NativeActions {
  version: string;
  reloadUi: () => void;
  showLogs: () => void;
  restartEngine: () => void;
  wipeData: () => void;
  addWorkspace: () => void;
}

export function SettingsDetail(props: SettingsDetailProps) {
  const { section, settings, toolsApi, health, workspaces, browserPrefs, native } = props;
  const [tools, setTools] = useState<ToolInfo[] | null>(null);
  const [toolsLoading, setToolsLoading] = useState(false);
  const [toolsError, setToolsError] = useState<string | null>(null);
  const draft = settings.draft;

  const loadTools = useCallback(async () => {
    if (tools || toolsLoading) return;
    setToolsLoading(true);
    setToolsError(null);
    try {
      setTools(await toolsApi.list());
    } catch (err) {
      setToolsError(err instanceof Error ? err.message : "工具列表加载失败");
    } finally {
      setToolsLoading(false);
    }
  }, [tools, toolsLoading, toolsApi]);

  if (!draft) {
    return (
      <div className="settings-page">
        <div className="settings-empty">
          {settings.error ? (
            <>
              <div className="settings-err">{settings.error}</div>
              <button type="button" className="settings-btn" onClick={() => void settings.reload()}>
                重试
              </button>
            </>
          ) : (
            <div className="settings-muted">正在读取设置…</div>
          )}
        </div>
      </div>
    );
  }

  const setPermission = (key: PermissionKey, value: PermissionDecision) => {
    settings.update({ [key]: value } as Partial<typeof draft>);
  };

  if (section === "permissions") {
    return (
      <div className="settings-page">
        <section className="settings-section">
          <h2 className="settings-title">
            <Icon name="check" size={14} />
            操作边界
          </h2>
          <p className="settings-lead">
            这四档决定 Agent 每类动作是否需要你点头。沙箱（目录越界、危险命令）始终在后一层兜底，
            不会因为这里放宽而消失。
          </p>
          {PERMISSION_KEYS.map((key) => (
            <div key={key} className="settings-permission">
              <span className="settings-label">{PERMISSION_LABELS[key]}</span>
              <Segmented
                ariaLabel={PERMISSION_LABELS[key]}
                value={draft[key]}
                options={DECISION_OPTIONS}
                onChange={(value) => setPermission(key, value)}
              />
            </div>
          ))}
          <button
            type="button"
            role="switch"
            aria-checked={draft.confirmDangerousAlways}
            className={`settings-switch ${draft.confirmDangerousAlways ? "settings-switch-on" : ""}`}
            onClick={() => settings.update({ confirmDangerousAlways: !draft.confirmDangerousAlways })}
          >
            <span className="settings-switch-track">
              <span className="settings-switch-knob" />
            </span>
            <span>高风险操作始终二次确认</span>
          </button>
          <button
            type="button"
            className="settings-btn settings-btn-primary"
            disabled={settings.saving}
            onClick={() => void settings.save()}
          >
            {settings.saving ? "保存中…" : "保存"}
          </button>
          {settings.error ? <div className="settings-err">{settings.error}</div> : null}
        </section>
      </div>
    );
  }

  if (section === "general") {
    const soulReason = health?.soul?.reason;
    return (
      <div className="settings-page">
        <section className="settings-section">
          <h2 className="settings-title">
            <Icon name="search" size={14} />
            搜索
          </h2>
          <label className="settings-field">
            <span className="settings-label">地址栏与 web_search 用的引擎</span>
            <Segmented
              ariaLabel="搜索引擎"
              value={draft.searchEngine}
              options={SEARCH_OPTIONS}
              onChange={(value) => settings.update({ searchEngine: value })}
            />
          </label>
          <div className="settings-muted">
            这里选的是**首选**引擎。首选取不到结果时会自动回退到另外两个（结果末尾会标注实际引擎）——
            Bing 的结果页结构本身不稳定，百度结果页依赖 JS 渲染，能解析出的条目通常少于 Bing，
            所以默认推荐 Bing。
          </div>
        </section>

        <section className="settings-section">
          <h2 className="settings-title">
            <Icon name="brain" size={14} />
            上下文
          </h2>
          <label className="settings-field">
            <span className="settings-label">上下文窗口（留空自动推断）</span>
            <input
              className="settings-input"
              inputMode="numeric"
              value={draft.contextWindow}
              placeholder="自动"
              onChange={(event) => settings.update({ contextWindow: event.target.value })}
            />
          </label>
          <label className="settings-field">
            <span className="settings-label">最大输出 token</span>
            <input
              className="settings-input"
              inputMode="numeric"
              value={draft.maxOutputTokens}
              placeholder="自动"
              onChange={(event) => settings.update({ maxOutputTokens: event.target.value })}
            />
          </label>
          <label className="settings-field">
            <span className="settings-label">
              压缩阈值 {draft.compressRatio ? "· " + Math.round(Number(draft.compressRatio) * 100) + "%" : "· 默认 75%"}
            </span>
            {/*
              用滑杆而不是纯输入框：这是一个"手感"参数，用户要能边调边看百分比，
              而不是盲输一个 0.62 再猜它意味着什么。
            */}
            <input
              className="settings-range"
              type="range"
              min={50}
              max={95}
              step={1}
              value={draft.compressRatio ? Math.round(Number(draft.compressRatio) * 100) : 75}
              onChange={(event) => settings.update({ compressRatio: String(Number(event.target.value) / 100) })}
            />
          </label>
          <div className="settings-muted">
            估算上下文超过窗口的该比例时压缩历史。调低 = 更早压缩、更省 token；调高 = 保留更多原文。
            留空用默认 75%。模型自带上限（拉列表时从上游读到的）优先于「自动推断」。
          </div>

          <label className="settings-field">
            <span className="settings-label">失败重连次数（0–8，留空默认 3）</span>
            <input
              className="settings-input"
              inputMode="numeric"
              value={draft.retryLimit}
              placeholder="3"
              onChange={(event) => settings.update({ retryLimit: event.target.value.replace(/[^0-9]/g, "") })}
            />
          </label>
          <div className="settings-muted">
            上游断流、连接被掐（terminated）、切基站时的瞬时失败会自动重试。
            手机网络抖动频繁，建议 3–5；设成 0 等于每次抖动都直接报错。
            若流已开始输出，重试会先「续接」已有内容，不会重复或丢弃。
          </div>
          <div className="settings-muted">
            每轮固定开销来自三处：记忆召回（最多 5 条、单条 200 字）、技能提示（只给名字与一句话）、
            以及工具清单。前两者已按"够用即可"压过；工具清单在会话里只在用到时才展开。
          </div>
        </section>

        <section className="settings-section">
          <h2 className="settings-title">
            <Icon name="sparkle" size={14} />
            小芽
          </h2>
          <button
            type="button"
            role="switch"
            aria-checked={draft.soulEnabled}
            className={`settings-switch ${draft.soulEnabled ? "settings-switch-on" : ""}`}
            onClick={() => settings.update({ soulEnabled: !draft.soulEnabled })}
          >
            <span className="settings-switch-track">
              <span className="settings-switch-knob" />
            </span>
            <span>自我成长（器魂）</span>
          </button>
          {soulReason ? <div className="settings-muted">状态：{soulReason}</div> : null}
          <div className="settings-muted">账本只在本机积累，不与桌面共用。</div>
          <button
            type="button"
            className="settings-btn settings-btn-primary"
            disabled={settings.saving}
            onClick={() => void settings.save()}
          >
            {settings.saving ? "保存中…" : "保存"}
          </button>
          {settings.notice ? <div className="settings-ok">{settings.notice}</div> : null}
          {settings.error ? (
            <div className="settings-err" onClick={settings.clearNotice}>
              {settings.error}
            </div>
          ) : null}
        </section>
      </div>
    );
  }

  if (section === "browser") {
    return (
      <div className="settings-page">
        <section className="settings-section">
          <h2 className="settings-title">
            <Icon name="globe" size={14} />
            外观
          </h2>
          <label className="settings-field">
            <span className="settings-label">工具条形态</span>
            <Segmented
              ariaLabel="浏览器界面形态"
              value={browserPrefs.mode}
              options={[
                { value: "normal", label: "传统" },
                { value: "capsule", label: "胶囊" },
              ]}
              onChange={(value) => browserPrefs.onChangeMode(value as "normal" | "capsule")}
            />
          </label>
          <div className="settings-muted">
            胶囊态把地址收成一颗胶囊，页面多出约 44px 可视高度；点胶囊随时展开完整工具条。
          </div>
        </section>

        <section className="settings-section">
          <h2 className="settings-title">
            <Icon name="shieldOff" size={14} />
            内容
          </h2>
          <button
            type="button"
            role="switch"
            aria-checked={browserPrefs.javaScriptEnabled}
            className={`settings-switch ${browserPrefs.javaScriptEnabled ? "settings-switch-on" : ""}`}
            onClick={browserPrefs.onToggleJavaScript}
          >
            <span className="settings-switch-track">
              <span className="settings-switch-knob" />
            </span>
            <span>允许网页运行脚本</span>
          </button>
          <div className="settings-muted">关掉后多数站点会显示不全，但更省电、更安全。</div>
          <button
            type="button"
            role="switch"
            aria-checked={browserPrefs.blockThirdParty}
            className={`settings-switch ${browserPrefs.blockThirdParty ? "settings-switch-on" : ""}`}
            onClick={browserPrefs.onToggleBlockThirdParty}
          >
            <span className="settings-switch-track">
              <span className="settings-switch-knob" />
            </span>
            <span>拦截第三方资源</span>
          </button>
          <button type="button" className="settings-btn settings-btn-ghost" onClick={browserPrefs.onClearHistory}>
            清除浏览记录
          </button>
        </section>

        <section className="settings-section">
          <div className="settings-muted">
            浏览器与 Agent 各自独立：浏览器只负责看网页；Agent 需要网页内容时走 web_fetch 或
            「就此页问 AI」。
          </div>
        </section>
      </div>
    );
  }

  if (section === "loop") {
    return <LoopPage api={props.loopApi} />;
  }

  if (section === "schedules") {
    return (
      <SchedulesPage
        api={props.schedulesApi}
        {...(props.onNotice ? { onNotice: props.onNotice } : {})}
        {...(props.onOpenSession ? { onOpenSession: props.onOpenSession } : {})}
      />
    );
  }

  if (section === "memory") {
    return (
      <MemoryPage
        api={props.memoryApi}
        onNotice={props.onNotice}
        onImportFromFile={() => void props.importContent?.("memory")}
      />
    );
  }

  if (section === "skills") {
    return <SkillsPage api={props.contentApi} onImport={() => void props.importContent?.("skill")} importing={props.importing} />;
  }

  if (section === "rules") {
    return <RulesPage api={props.contentApi} onImport={() => void props.importContent?.("rule")} importing={props.importing} />;
  }

  if (section === "extensions") {
    return (
      <ExtensionsPage
        api={props.contentApi}
        onNotice={props.onNotice}
        onImport={() => void props.importContent?.("extension")}
        importing={props.importing}
      />
    );
  }

  if (section === "mcp") {
    // MCP 有自己的页面（增删/连接/看 stderr），这里只做转发。
    return <McpPage api={props.mcpApi} onNotice={props.onNotice ?? (() => {})} />;
  }

  if (section === "workspace") {
    return (
      <div className="settings-page">
        <section className="settings-section">
          <h2 className="settings-title">
            <Icon name="folders" size={14} />
            工作区
          </h2>
          <p className="settings-lead">
            工作区就是工作根下的一个目录。会话的工具执行目录跟随它所属的工作区，
            不同项目的 AGENTS.md 互不影响。
          </p>
          <ul className="settings-workspace-list">
            {workspaces.map((workspace) => (
              <li key={workspace.id} className="settings-workspace-item">
                <Icon name="folder" size={15} />
                <span className="settings-workspace-main">
                  <span className="settings-workspace-name">{workspace.name}</span>
                  <span className="settings-workspace-path">{workspace.path}</span>
                </span>
                <span className="settings-workspace-count">{workspace.sessionCount}</span>
              </li>
            ))}
          </ul>
        </section>

        <section className="settings-section">
          <h2 className="settings-title">
            <Icon name="lock" size={14} />
            存储
          </h2>
          <dl className="settings-about">
            <div className="settings-about-row">
              <dt>工作根</dt>
              <dd className="settings-about-path">{health?.workspace ?? draft ? health?.workspace ?? "未知" : "未知"}</dd>
            </div>
            <div className="settings-about-row">
              <dt>数据目录</dt>
              <dd className="settings-about-path">{health?.dataDir ?? "未知"}</dd>
            </div>
          </dl>
          <div className="settings-muted">卸载应用会清除数据目录；工作区里的文件不受影响。</div>
        </section>
      </div>
    );
  }

  if (native) {
    // 「关于」页还要承载原生壳的运维动作（原生顶栏删掉后搬过来）。
    return (
      <div className="settings-page">
        <section className="settings-section">
          <h2 className="settings-title">
            <Icon name="bulb" size={14} />
            关于
          </h2>
          <dl className="settings-about">
            <div className="settings-about-row">
              <dt>版本</dt>
              <dd>{native.version || health?.version || "未知"}</dd>
            </div>
            <div className="settings-about-row">
              <dt>工作根</dt>
              <dd className="settings-about-path">{health?.workspace ?? "未知"}</dd>
            </div>
            <div className="settings-about-row">
              <dt>数据目录</dt>
              <dd className="settings-about-path">{health?.dataDir ?? "未知"}</dd>
            </div>
          </dl>

          <div className="settings-action-list">
            <button type="button" className="settings-action" onClick={native.addWorkspace}>
              <Icon name="workspaceAdd" size={16} />
              增加工作区
            </button>
            <button type="button" className="settings-action" onClick={native.reloadUi}>
              <Icon name="refresh" size={16} />
              重新加载界面
            </button>
            <button type="button" className="settings-action" onClick={native.showLogs}>
              <Icon name="code" size={16} />
              查看内核日志
            </button>
            <button type="button" className="settings-action" onClick={native.restartEngine}>
              <Icon name="restore" size={16} />
              重启内核
            </button>
            <button type="button" className="settings-action settings-action-danger" onClick={native.wipeData}>
              <Icon name="trash" size={16} />
              清除全部数据
            </button>
          </div>
        </section>
      </div>
    );
  }

  return (
    <div className="settings-page">
      <section className="settings-section">
        <h2 className="settings-title">
          <Icon name="bulb" size={14} />
          关于
        </h2>
        <dl className="settings-about">
          <div className="settings-about-row">
            <dt>版本</dt>
            <dd>{health?.version ?? "未知"}</dd>
          </div>
          <div className="settings-about-row">
            <dt>协议</dt>
            <dd>v{health?.protocol ?? "?"}</dd>
          </div>
          <div className="settings-about-row">
            <dt>工具数量</dt>
            <dd>{tools?.length ?? health?.tools ?? 0}</dd>
          </div>
          <div className="settings-about-row">
            <dt>会话数</dt>
            <dd>{health?.sessions ?? 0}</dd>
          </div>
        </dl>

        <details
          className="settings-tools"
          onToggle={(event) => {
            if (event.currentTarget.open) void loadTools();
          }}
        >
          <summary>
            <Icon name="devtools" size={13} />
            已注册工具
          </summary>
          {toolsLoading ? <div className="settings-muted">加载中…</div> : null}
          {toolsError ? <div className="settings-err">{toolsError}</div> : null}
          {tools && tools.length === 0 ? <div className="settings-muted">宿主未返回工具</div> : null}
          {tools && tools.length > 0 ? (
            <ul className="settings-tool-list">
              {tools.map((tool) => (
                <li key={tool.name} className="settings-tool-item">
                  <span className="settings-tool-name">{tool.name}</span>
                  <span className="settings-tool-cat">{tool.category}</span>
                  {tool.description ? <span className="settings-tool-desc">{tool.description}</span> : null}
                </li>
              ))}
            </ul>
          ) : null}
        </details>
      </section>
    </div>
  );
}
