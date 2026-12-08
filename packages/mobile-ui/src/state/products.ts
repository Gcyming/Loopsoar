/**
 * 「本轮主要产物」：从时间线里挑出真正值得展示的改动。
 *
 * 为什么不能把所有产物都列出来（用户明确要求）：一次任务常常写十几个文件
 * （配置、临时脚本、日志、中间产物），全列出来等于把最有用的那几个淹掉。
 * 这里做三件事：
 *   ① 按路径去重，**保留最后一次**——同一文件被改多次时，用户要看的是最终状态；
 *   ② 滤掉噪音路径（依赖目录、构建产物、日志、临时/备份文件）；
 *   ③ 按改动量排序，只留前 N 个，其余聚合成「还有 N 个」。
 *
 * 解析与 diff 计算直接复用 PC 的 loopsoar-ui/artifacts（纯逻辑、同一份协议），
 * 这里只加"挑主要的"这层策略——它是产品判断，不该混进解析器。
 */
import {
  diffLines,
  diffStat,
  parseDiffResult,
  type ProductFile,
} from "loopsoar-ui/artifacts";
import type { MobileTimelineStep } from "../api/types.js";

/** 噪音路径：这些不是"产物"，它们是过程或依赖。 */
const NOISE_PATTERNS: RegExp[] = [
  /(^|\/)node_modules\//i,
  /(^|\/)\.git\//i,
  /(^|\/)dist\//i,
  /(^|\/)\.loopsoar\//i,
  /(^|\/)\.tmp\//i,
  /(^|\/)__pycache__\//i,
  /(^|\/)\.venv\//i,
  /\.(log|bak|tmp|lock|map)$/i,
  /(^|\/)\.DS_Store$/i,
];

export interface PrimaryProducts {
  /** 值得展示的产物（按改动量排序，最多 limit 个）。 */
  items: ProductFile[];
  /** 被省略的数量（给「还有 N 个」用）。 */
  hidden: number;
}

export const PRIMARY_PRODUCT_LIMIT = 3;

/** 这条路径算不算"产物"（而不是过程文件/依赖）。 */
export function isProductPath(path: string): boolean {
  const normalized = path.replace(/\\/g, "/");
  return !NOISE_PATTERNS.some((pattern) => pattern.test(normalized));
}

/**
 * 收集本轮主要产物。
 *
 * 只接受**工具步骤**里的 diff 标记（file_write 写的），不猜正文——
 * 正文里出现文件名不代表文件被改过。
 */
export function collectPrimaryProducts(
  timeline: readonly MobileTimelineStep[],
  limit = PRIMARY_PRODUCT_LIMIT,
): PrimaryProducts {
  // ① 去重保最后：同一路径被写多次时，后写的才是最终状态
  const latest = new Map<string, { oldText: string; newText: string }>();
  for (const step of timeline) {
    if (step.kind !== "tool" || !step.result) continue;
    const { diff } = parseDiffResult(step.result);
    if (!diff || !isProductPath(diff.path)) continue;
    latest.set(diff.path, { oldText: diff.oldText, newText: diff.newText });
  }

  const all: ProductFile[] = [];
  for (const [path, { oldText, newText }] of latest) {
    const stat = diffStat(diffLines(oldText, newText));
    all.push({
      path,
      label: path.split("/").pop() ?? path,
      ...stat,
      oldText,
      newText,
    });
  }

  // ② 排序：改动量大的优先；同量按路径稳定排序（避免每次渲染顺序抖动）
  all.sort((a, b) => b.add + b.del - (a.add + a.del) || a.path.localeCompare(b.path));
  return { items: all.slice(0, limit), hidden: Math.max(0, all.length - limit) };
}

/** 工具步骤的展示文本里要剥掉 diff 标记，否则用户会看到一长串 base64。 */
export { stripDiffMarkers } from "loopsoar-ui/artifacts";
