/**
 * 器魂决策 → 器可执行的阶段配置（soul/plan）。
 *
 * 为什么需要这一层：`applyDeclarativeLoop`（shell/main/loopRuntime.ts:148-248）的
 * `stages` 语义是「**关掉的**阶段其工具被 blocked」，而**开启的**阶段只有显式写了 `tools`
 * 才参与收窄（`restrictToStageTools`）。也就是说只写 `enabled:true` 并不能做到「只开这几路」。
 *
 * 所以器魂说「这一轮只开 browse + workspace」之后，必须把这条决策翻译成
 * **每路都带 tools** 的 stages 数组，循环才会真的只保留那几把锋刃：
 *   · 开启的路：`tools` 取自 LOOP_STAGE_CATALOG（单一产地）
 *   · 关闭的路：`enabled:false`（双保险：既 blocked 又不参与收窄）
 *
 * 这一层是纯数据转换，不改 loopRuntime，也不碰任何权限判定。
 */
import {
  LOOP_STAGE_CATALOG,
  LOOP_STAGE_IDS,
  type LoopStageConfig,
  type LoopStageId,
} from "loopsoar-contracts/schemas";
import type { SoulDecision } from "./decide.js";

/**
 * 把决策翻译成 LoopStageConfig[]。
 *
 * @param decision decide() 的结果
 * @param opts.onlyEnabled 为 true 时只返回开启的阶段（默认 false：返回全部六路，关闭的标 false）
 *   —— 返回全部更利于用户在设置页看到「为什么这一路没开」。
 */
export function toLoopStages(
  decision: SoulDecision,
  opts: { onlyEnabled?: boolean } = {},
): LoopStageConfig[] {
  const open = new Set<LoopStageId>(decision.stages);
  const catalog = new Map(LOOP_STAGE_CATALOG.map((stage) => [stage.id, stage]));

  return LOOP_STAGE_IDS.filter((id) => !opts.onlyEnabled || open.has(id)).map((id) => {
    const enabled = open.has(id);
    if (!enabled) return { id, enabled: false };
    const def = catalog.get(id);
    // 显式写 tools 才会触发 restrictToStageTools —— 这是「只开这几路」能生效的关键
    return {
      id,
      enabled: true,
      ...(def && def.tools.length > 0 ? { tools: [...def.tools] } : {}),
    };
  });
}

/**
 * 自动器魂只给阶段建议，不再接管工具面。
 *
 * 关键词分类无法可靠覆盖“帮我看下 package.json”“解释这段代码”“修一下登录页 bug”
 * 这类真实表达；一旦按错分类封工具，模型会连读取、执行或编辑能力一起失去。
 * 真正需要裁剪工具面的场景由用户在 Agent-Loop 里显式配置阶段并持久化，不靠这里猜。
 */
export function shouldNarrow(_decision: SoulDecision): boolean {
  return false;
}

/**
 * 这一轮允许出现的工具名集合（给调用方做自检/展示用，不用于授权）。
 *
 * 注意：**这不是权限白名单**。真正的拦截在 `applyDeclarativeLoop` 的 gatedExecutor
 * 与 sandbox/permissions 链上；这里只是把器魂的选择摊开，便于日志与测试核对。
 */
export function allowedToolNames(decision: SoulDecision): string[] {
  const open = new Set<LoopStageId>(decision.stages);
  const names = new Set<string>(decision.extraTools ?? []);
  for (const stage of LOOP_STAGE_CATALOG) {
    if (!open.has(stage.id)) continue;
    for (const tool of stage.tools) names.add(tool);
  }
  return [...names].sort();
}

/**
 * 本轮该被**关掉**的工具名；`null` = 不干预。
 *
 * 为什么用黑名单而不是白名单：`LOOP_STAGE_CATALOG` 只覆盖内置的 50 把锋刃。
 * 用户自定义工具、MCP 工具、扩展工具**都不在任何一路里**（`applyDeclarativeLoop:171`
 * 的注释也点了这一点：未写 tools 的阶段不参与收窄，避免误伤动态工具）。
 * 若按白名单收窄，这些工具会被全部误杀 —— 那是把「聚焦」做成了「封禁」。
 *
 * 器魂的语义因此收敛为：**只关掉「明确属于某一未开启阶段」的工具，其余不动。**
 */
export function blockedBySoul(decision: SoulDecision): Set<string> | null {
  void decision;
  return null;
}

/**
 * 这一轮被关掉的路及其连带失效的工具（用于如实告诉用户"我没开那几路"）。
 */
export function blockedToolNames(decision: SoulDecision): string[] {
  const open = new Set<LoopStageId>(decision.stages);
  const names = new Set<string>();
  for (const stage of LOOP_STAGE_CATALOG) {
    if (open.has(stage.id)) continue;
    for (const tool of stage.tools) names.add(tool);
  }
  const extra = new Set(decision.extraTools ?? []);
  return [...names].filter((name) => !extra.has(name)).sort();
}
