/**
 * 工具装配：把"注册哪些工具"从组合根挪出来。
 *
 * 为什么单独成文件：server.ts 是组合根，有体量天花板（tests/guards/source-size）。
 * 而"注册哪些工具、按什么顺序、谁依赖谁"本身就是一段可读的策略，
 * 塞在 1400 行的启动流程里既难看也难改。
 */
import type { ToolRegistry } from "loopsoar-core/tools/registry";
import type { BrowseProxyOptions } from "./browseProxy.js";
import type { LlmClient } from "loopsoar-core/llm";
import type { ToolDefinition } from "loopsoar-core/tools/registry";
import { BackgroundJobs, registerBackgroundTools } from "./backgroundTools.js";
import { CheckpointStore, registerCheckpointTools } from "./checkpointTools.js";
import { createDocTools } from "./docTools.js";
import { createBrowserTools } from "./browserTools.js";
import { SubagentRuns, createSubagentTools } from "./subagentTools.js";
import { createTraceTools } from "./traceTools.js";
import { createSkillTools } from "./skillTools.js";
import { createPraxisAndOfficeTools } from "./praxisTools.js";
import { createOpsBashTool } from "loopsoar-mobile-terminal";
import { createOpsRunCodeTool } from "loopsoar-mobile-terminal";
import type { ExecEngine } from "loopsoar-mobile-terminal";
import { registerMobileTools, type ToolPackDeps } from "./tools.js";

export interface ToolPackOptions extends Omit<ToolPackDeps, "registry"> {
  registry: ToolRegistry;
  execEngine: ExecEngine;
  backgroundJobs: BackgroundJobs;
  /** 取某会话的客户端（会话级模型覆盖已由调用方解析）。 */
  getLlm: (sessionId?: string) => LlmClient | undefined;
  /** 宿主注入的额外工具（测试/扩展用）。 */
  extraTools?: readonly ToolDefinition[];
  /** 检查点存储（缺省不注册 checkpoint_* 工具）。 */
  checkpoints?: CheckpointStore;
  /** 文本浏览器的抓取依赖（缺省不注册 browser_* 工具）。 */
  browse?: BrowseProxyOptions;
  /** 子代理运行记录（缺省自建一份）。 */
  runs?: SubagentRuns;
  /** 某会话的 journal 路径（缺省不注册 trace_* 工具）。 */
  journalOf?: (sessionId: string) => string | undefined;
  /** 技能库目录（缺省不注册 skill_import / skill_candidate）。 */
  skillsDir?: string;
}

/**
 * 注册全部工具。顺序有意义：
 *   1. 平台/终端工具先注册（file_* 等基础能力依赖它们的产物）；
 *   2. 再注册工具包（memory/skill/web/todo/ask）；
 *   3. 最后是"元工具"（子代理、后台任务）——它们会读到已注册的工具面来裁剪自己。
 */
export function registerAllTools(opts: ToolPackOptions): BackgroundJobs {
  const { registry, execEngine, backgroundJobs, getLlm } = opts;
  registry.register(createOpsBashTool({ engine: execEngine }));
  registry.register(createOpsRunCodeTool({ engine: execEngine }));
  registerMobileTools({
    registry,
    workspaceRoot: opts.workspaceRoot,
    memory: opts.memory,
    skills: opts.skills,
    todos: opts.todos,
    ask: opts.ask,
    searchEngine: opts.searchEngine,
    platform: opts.platform,
  });
  // 文档读取（pdf/docx/xlsx）：与 PC 同名工具，实现是零依赖的。
  for (const tool of createDocTools()) registry.register(tool);
  // 文本浏览器：手机上碰不到 WebView 的 DOM，所以做成"抓页面 + 按编号跟链接"。
  if (opts.browse) for (const tool of createBrowserTools({ browse: opts.browse })) registry.register(tool);
  // 规则验证与格式转换（praxis_check / office_convert）：都落文件，需要工作区根。
  for (const tool of createPraxisAndOfficeTools({ workspaceRoot: opts.workspaceRoot })) registry.register(tool);
  // 技能导入与沉淀（skill_import / skill_candidate）。
  if (opts.skillsDir) {
    for (const tool of createSkillTools({ skillsDir: opts.skillsDir, workspaceRoot: opts.workspaceRoot })) registry.register(tool);
  }
  // 轨迹统计（trace_summary / trace_read）：直接读 journal，不另建采集器。
  if (opts.journalOf) for (const tool of createTraceTools({ journalOf: opts.journalOf })) registry.register(tool);
  // 元工具：子代理按"已注册的工具面"裁剪自己的可用集，所以必须最后注册。
  if (opts.checkpoints) registerCheckpointTools(registry, { store: opts.checkpoints });
  const runs = opts.runs ?? new SubagentRuns();
  for (const tool of createSubagentTools({ registry, getLlm, runs })) registry.register(tool);
  registerBackgroundTools(registry, { engine: () => execEngine, jobs: backgroundJobs });
  for (const tool of opts.extraTools ?? []) registry.register(tool, { force: true });
  return backgroundJobs;
}
