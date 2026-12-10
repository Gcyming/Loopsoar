/**
 * 移动端 / 桌面端能力对照表。
 *
 * 为什么需要它：用户明确要求"两端同步发布"。光靠人记，PC 加了新工具移动端永远想不起来补；
 * 这张表把"哪些已对齐、哪些是刻意不做的"写死，再由守卫测试对着真实工具清单校验——
 * PC 新增一个工具而移动端没跟上时，CI 会直接失败并指名道姓。
 */

export interface ParityRow {
  /** 桌面端工具名。 */
  tool: string;
  /** 移动端状态。 */
  status: "shipped" | "intentionally-absent";
  /** 为什么不做（intentionally-absent 必填）。 */
  reason?: string;
}

export const TOOL_PARITY: readonly ParityRow[] = [
  // ── 已对齐
  { tool: "file_read", status: "shipped" },
  { tool: "file_write", status: "shipped" },
  { tool: "web_search", status: "shipped" },
  { tool: "web_fetch", status: "shipped" },
  { tool: "memory_add", status: "shipped" },
  { tool: "memory_delete", status: "shipped" },
  { tool: "memory_search", status: "shipped" },
  { tool: "memory_update", status: "shipped" },
  { tool: "todo_write", status: "shipped" },
  { tool: "skill_list", status: "shipped" },
  { tool: "skill_read", status: "shipped" },
  { tool: "ask_user", status: "shipped" },
  { tool: "pdf_read", status: "shipped" },
  { tool: "docx_read", status: "shipped" },
  { tool: "xlsx_read", status: "shipped" },
  { tool: "office_read", status: "shipped" },
  { tool: "checkpoint_list", status: "shipped" },
  { tool: "checkpoint_restore", status: "shipped" },
  { tool: "browser_navigate", status: "shipped" },
  { tool: "browser_snapshot", status: "shipped" },
  { tool: "browser_click", status: "shipped" },
  { tool: "browser_back", status: "shipped" },
  { tool: "browser_read", status: "shipped" },
  { tool: "delegate_child", status: "shipped" },
  { tool: "terminal_background", status: "shipped" },
  { tool: "terminal_output", status: "shipped" },
  { tool: "terminal_kill", status: "shipped" },
  { tool: "terminal_tasks", status: "shipped" },
  { tool: "mcp_resources", status: "shipped" },
  { tool: "mcp_read_resource", status: "shipped" },
  { tool: "mcp_prompts", status: "shipped" },
  { tool: "mcp_get_prompt", status: "shipped" },
  // 同义不同名：手机端用 ops_* 命名（与 harness 一致），能力对齐
  { tool: "terminal_run", status: "shipped" },
  // ── 刻意不做（每条都写清原因，避免被当成"忘了"）
  { tool: "browser_type", status: "intentionally-absent", reason: "文本浏览器没有输入框语义，#eN 只能跟链接" },
  { tool: "browser_press_key", status: "intentionally-absent", reason: "同上：没有焦点/按键模型" },
  { tool: "browser_screenshot", status: "intentionally-absent", reason: "宿主进程渲染不了 WebView 画面" },
  { tool: "browser_cookies", status: "intentionally-absent", reason: "手机端没有独立的 Chromium 会话存储" },
  { tool: "browser_downloads", status: "intentionally-absent", reason: "下载走文件系统，由用户主导" },
  { tool: "browser_upload", status: "intentionally-absent", reason: "没有文件选择器语义" },
  { tool: "browser_tabs", status: "intentionally-absent", reason: "文本浏览器单页栈，无标签概念" },
  { tool: "browser_drag", status: "intentionally-absent", reason: "无指针模型" },
  { tool: "browser_hover", status: "intentionally-absent", reason: "无指针模型" },
  { tool: "browser_select", status: "intentionally-absent", reason: "无表单控件语义" },
  { tool: "browser_wait", status: "intentionally-absent", reason: "抓取是同步完成的，无需等待 DOM 就绪" },
  { tool: "browser_dismiss_popup", status: "intentionally-absent", reason: "无弹窗渲染" },
  { tool: "browser_diagnostics", status: "intentionally-absent", reason: "无浏览器引擎可诊断" },
  { tool: "delegate_parallel", status: "intentionally-absent", reason: "手机上并行子代理收益低、内存紧，先只给串行委派" },
  { tool: "subagent_read", status: "intentionally-absent", reason: "子代理结果已同步回灌，不需要单独读" },
  { tool: "subagent_resume", status: "intentionally-absent", reason: "同上：一次性委派模型" },
  { tool: "subagent_tasks", status: "intentionally-absent", reason: "同上：一次性委派模型" },
  { tool: "trace_read", status: "intentionally-absent", reason: "手机端没有 trace 采集管线" },
  { tool: "trace_summary", status: "intentionally-absent", reason: "同上" },
  { tool: "praxis_check", status: "intentionally-absent", reason: "桌面工作流专用，手机上无对应场景" },
  { tool: "skill_import", status: "intentionally-absent", reason: "导入走设置页的文件选择器（contentApi），不给模型一个写 SKILL.md 的工具" },
  { tool: "skill_candidate", status: "intentionally-absent", reason: "同上：技能沉淀是用户主动动作" },
] as const;

/** 桌面端仍然比移动端强的整块能力（非工具级，写在文档里便于对账）。 */
export const CAPABILITY_GAPS: readonly { area: string; reason: string }[] = [
  { area: "浏览器画面与交互", reason: "WebView 跨进程 + CSP，宿主拿不到 DOM/画面" },
  { area: "自动更新", reason: "APK 更新走系统安装器，不做静默升级" },
  { area: "扩展市场", reason: "只跑本机已装扩展（extensionHost 裁掉市场/信任/签名）" },
  { area: "多窗口并行", reason: "手机没有并列窗口的屏幕空间" },
  { area: "外观主题", reason: "移动端只有一套深色主题" },
] as const;
