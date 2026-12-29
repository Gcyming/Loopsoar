/**
 * 通用偏好（设置 · 通用）：默认值 / 合并（纯逻辑）。
 *
 * schema 唯一产地是契约层（packages/contracts/src/schemas.ts 的 PreferencesSchema）：
 * 壳层受信入口用它 safeParse，UI 用它的推断类型渲染。core 若再自持一份 schema，
 * 两边字段必然漂移 —— 契约侧不认识的字段会被 zod 默认 strip 掉，落盘时静默回默认值。
 * 因此这里只保留「默认值 + 合并行为 + 搜索引擎 URL」，字段定义一律从契约导入。
 */
import { PreferencesSchema, type PreferencesData } from "loopsoar-contracts/schemas";
import { buildSearchUrl, type SearchEngine } from "loopsoar-contracts/omnibox";

/** 动效强度枚举（由契约 schema 推导，保留旧导出名以免调用点断裂）。 */
export const AnimationsSchema = PreferencesSchema.shape.animations;
export type Animations = PreferencesData["animations"];

export type Preferences = PreferencesData;

export const DEFAULT_PREFERENCES: Preferences = {
  language: "zh-CN",
  animations: "full",
  restoreSession: true,
  // 桌面端默认「关闭 = 最小化到托盘」：定时任务/后台回合继续跑，托盘菜单里才真正退出。
  closeBehavior: "tray" as const,
  searchEngine: "bing",
  downloadDir: "",
  workspaceRoot: "",
  memoryStorePath: "",
  memoryVectorBackend: "flat",
  memoryAutoCapture: true,
  memoryMergeMaxChars: 5000,
  memoryRerankMaxCandidates: 30,
  memoryRerankMaxCandidateChars: 400,
  skillAutoCandidate: false,
  sidebarWidth: 360,
  theme: "soft",
  sidebarMode: "docked",
  browserOpenLayout: "docked",
  agentMaxRounds: 80,
  /**
   * 工具调用上限默认值。
   *
   * 为什么从 100 提高：一次真实的文档/调研任务（逐页读、逐张解析、批量 grep）
   * 很容易在一两轮里用掉上百次调用，于是「轮次才用了几轮就被工具闸掐断」——
   * 用户看到的是「任务未完成」，实际是闸门太浅。硬上限仍是 BUDGET_HARD（10000），
   * 这里只把默认值调到跟实际任务规模相称的水平。
   */
  agentMaxToolCalls: 400,
  agentRepeatToolWarn: 5,
  agentRepeatToolStop: 30,
  reasoningEffort: "",
  loopId: "",
  agentId: "",
  adBlockEnabled: true,
  notificationsEnabled: true,
  notificationSoundEnabled: true,
  imageInputEnabled: true,
  soulEnabled: true,
  contextCompressRatio: 0.75,
  sensitiveAlwaysConfirm: true,
  desktopScreenOperationEnabled: true,
  // 远程网关默认关：装好不等于要对外。打开后才在 127.0.0.1 上起一扇门。
  gatewayEnabled: false,
  gatewayPort: 8471,
  // 远程执行默认关：能看见和能动手是两个量级的授权，必须分别打开。
  gatewayExecEnabled: false,
  // 开机自启默认关：不替用户决定侵入性动作。
  launchAtLogin: false,
};

/** 合并：未知字段丢弃、缺字段补默认、非法值抛可读错误。 */
export function mergePreferences(raw: unknown): Preferences {
  const source = typeof raw === "object" && raw !== null ? { ...(raw as Record<string, unknown>) } : {};
  // 历史兼容：旧版本默认搜索引擎是 DuckDuckGo（已下线），读到旧配置时迁移到 Bing，
  // 否则 schema 校验失败会把整份偏好判为非法（用户升级后设置页直接报错）。
  if (source.searchEngine === "duckduckgo" || typeof source.searchEngine !== "string") {
    delete source.searchEngine;
  }
  // 历史兼容：旧版把「小窗化」持久化成 float；现在 float 是打开独立窗口的动作，
  // 持久化状态只允许 docked/collapsed，旧值迁移到 docked，避免整份偏好判为非法。
  if (source.sidebarMode === "float") source.sidebarMode = "docked";
  // 历史兼容：「每次询问」策略已下线（首启向导选一次，之后在设置里改）。
  // 老配置里的 "ask" 迁移为默认的 docked，否则 schema 校验失败会让整份偏好判为非法。
  if (source.browserOpenLayout === "ask") source.browserOpenLayout = "docked";
  const merged = { ...DEFAULT_PREFERENCES, ...source };
  const parsed = PreferencesSchema.safeParse(merged);
  if (!parsed.success) {
    const detail = parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("；");
    throw new Error(`偏好配置非法：${detail}`);
  }
  return {
    ...parsed.data,
    downloadDir: parsed.data.downloadDir ?? "",
    workspaceRoot: parsed.data.workspaceRoot ?? "",
    memoryStorePath: parsed.data.memoryStorePath ?? "",
    memoryVectorBackend: parsed.data.memoryVectorBackend ?? "flat",
    memoryMergeMaxChars: parsed.data.memoryMergeMaxChars ?? 5000,
    memoryRerankMaxCandidates: parsed.data.memoryRerankMaxCandidates ?? 30,
    memoryRerankMaxCandidateChars: parsed.data.memoryRerankMaxCandidateChars ?? 400,
    // 旧默认 40 在长任务里频繁触发轮次闸；未显式改过的用户迁移到 80。
    agentMaxRounds: parsed.data.agentMaxRounds === undefined || parsed.data.agentMaxRounds === 40 ? 80 : parsed.data.agentMaxRounds,
    // 旧默认 100 是「一轮读几个文件就没了」的量级；未显式改过的用户迁移到 400。
    // 仍只迁移旧默认值：用户自己填的数字一律尊重。
    agentMaxToolCalls:
      parsed.data.agentMaxToolCalls === undefined || parsed.data.agentMaxToolCalls === 100
        ? 400
        : parsed.data.agentMaxToolCalls,
    agentRepeatToolWarn: parsed.data.agentRepeatToolWarn ?? 5,
    agentRepeatToolStop: parsed.data.agentRepeatToolStop ?? 30,
    reasoningEffort: parsed.data.reasoningEffort ?? "",
    loopId: parsed.data.loopId ?? "",
    agentId: parsed.data.agentId ?? "",
    adBlockEnabled: parsed.data.adBlockEnabled ?? true,
    notificationsEnabled: parsed.data.notificationsEnabled ?? true,
    notificationSoundEnabled: parsed.data.notificationSoundEnabled ?? true,
    sensitiveAlwaysConfirm: parsed.data.sensitiveAlwaysConfirm ?? true,
    desktopScreenOperationEnabled: parsed.data.desktopScreenOperationEnabled ?? true,
    theme: parsed.data.theme ?? "soft",
    sidebarMode: parsed.data.sidebarMode ?? "docked",
    browserOpenLayout: parsed.data.browserOpenLayout ?? "docked",
    closeBehavior: parsed.data.closeBehavior ?? "tray",
  };
}

/**
 * 搜索引擎 → omnibox 搜索 URL 模板已收口到 loopsoar-contracts/omnibox 的 buildSearchUrl；
 * 这里保留 re-export 只为兼容旧 import，不再提供第二份 switch。
 */
export function searchUrlFor(engine: SearchEngine, term: string): string {
  return buildSearchUrl(term, engine);
}
