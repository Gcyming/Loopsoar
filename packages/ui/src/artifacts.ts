/**
 * 产物/引用/差异的纯逻辑（无 React、无 IO）：
 *   · 从工具结果里解析内嵌 diff 标记（file_write 产物）；
 *   · 简单行级 diff（LCS 的动态规划实现只用于小文件，超阈值退化为整块替换）；
 *   · 从时间线收集「参考内容」（读过的文件 / 访问过的网址）与「产物」（写入的文件）。
 *
 * 为什么独立成模块：时间线渲染（TimelineView）与会话级产物面板都要用同一份解析，
 * 放两处必然漂移；这里的函数全部可单测。
 */
import type { TimelineStep } from "./timeline.js";

export interface FileDiff {
  path: string;
  oldText: string;
  newText: string;
  checkpointId?: string;
}

export interface DiffLine {
  op: "=" | "+" | "-";
  text: string;
}

export interface ProductFile {
  path: string;
  label: string;
  add: number;
  del: number;
  oldText: string;
  newText: string;
  checkpointId?: string;
}

const DIFF_OPEN = "[__loops_diff__]";
const DIFF_CLOSE = "[/__loops_diff__]";

/** 把文件改动编码进工具结果（服务端用；UI 解析后隐藏）。 */
export function encodeDiffMarker(diff: FileDiff): string {
  return `${DIFF_OPEN}${base64Encode(JSON.stringify(diff))}${DIFF_CLOSE}`;
}

const B64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

/** 纯 JS base64（浏览器/Node/测试环境一致，不依赖 Buffer/atob 的可用性）。 */
function base64Encode(text: string): string {
  const bytes = new TextEncoder().encode(text);
  let out = "";
  for (let i = 0; i < bytes.length; i += 3) {
    const b0 = bytes[i];
    const b1 = bytes[i + 1] ?? 0;
    const b2 = bytes[i + 2] ?? 0;
    out += B64[b0 >> 2];
    out += B64[((b0 & 3) << 4) | (b1 >> 4)];
    out += i + 1 < bytes.length ? B64[((b1 & 15) << 2) | (b2 >> 6)] : "=";
    out += i + 2 < bytes.length ? B64[b2 & 63] : "=";
  }
  return out;
}

function base64Decode(payload: string): string {
  const clean = payload.replace(/[^A-Za-z0-9+/=]/g, "");
  const bytes: number[] = [];
  for (let i = 0; i < clean.length; i += 4) {
    const c0 = B64.indexOf(clean[i]);
    const c1 = B64.indexOf(clean[i + 1]);
    const c2 = clean[i + 2] === "=" ? -1 : B64.indexOf(clean[i + 2]);
    const c3 = clean[i + 3] === "=" ? -1 : B64.indexOf(clean[i + 3]);
    if (c0 < 0 || c1 < 0) continue;
    bytes.push((c0 << 2) | (c1 >> 4));
    if (c2 >= 0) bytes.push(((c1 & 15) << 4) | (c2 >> 2));
    if (c3 >= 0) bytes.push(((c2 & 3) << 6) | c3);
  }
  return new TextDecoder().decode(new Uint8Array(bytes));
}

/** 从任意文本里剥离 diff 标记（模型可能把工具结果原样复述进正文）。 */
export function stripDiffMarkers(text: string): string {
  return text.replace(/\[__loops_diff__\][\s\S]*?\[\/__loops_diff__\]/g, "").trim();
}

/** 从工具结果分离「人类可读文本」与「diff 数据」。 */
export function parseDiffResult(result: string | undefined): { clean: string; diff: FileDiff | null } {
  const raw = result ?? "";
  const start = raw.indexOf(DIFF_OPEN);
  const end = raw.indexOf(DIFF_CLOSE, start + DIFF_OPEN.length);
  if (start < 0 || end < 0) return { clean: raw, diff: null };
  const payload = raw.slice(start + DIFF_OPEN.length, end);
  const clean = `${raw.slice(0, start)}${raw.slice(end + DIFF_CLOSE.length)}`.trim();
  try {
    const parsed = JSON.parse(base64Decode(payload)) as Partial<FileDiff>;
    if (typeof parsed.path !== "string" || typeof parsed.oldText !== "string" || typeof parsed.newText !== "string") {
      return { clean, diff: null };
    }
    return {
      clean,
      diff: {
        path: parsed.path.replace(/\\/g, "/"),
        oldText: parsed.oldText,
        newText: parsed.newText,
        ...(typeof parsed.checkpointId === "string" && parsed.checkpointId ? { checkpointId: parsed.checkpointId } : {}),
      },
    };
  } catch {
    return { clean, diff: null };
  }
}

/** 行级 diff：小文本用 LCS；超大文本退化为「全删 + 全增」避免界面卡死。 */
export function diffLines(oldText: string, newText: string, maxLines = 400): DiffLine[] {
  const oldLines = oldText.split("\n");
  const newLines = newText.split("\n");
  if (oldLines.length + newLines.length > maxLines) {
    return [
      ...oldLines.map((text) => ({ op: "-" as const, text })),
      ...newLines.map((text) => ({ op: "+" as const, text })),
    ];
  }
  const width = newLines.length + 1;
  const table: number[][] = Array.from({ length: oldLines.length + 1 }, () => new Array<number>(width).fill(0));
  for (let i = oldLines.length - 1; i >= 0; i -= 1) {
    for (let j = newLines.length - 1; j >= 0; j -= 1) {
      table[i][j] = oldLines[i] === newLines[j] ? table[i + 1][j + 1] + 1 : Math.max(table[i + 1][j], table[i][j + 1]);
    }
  }
  const lines: DiffLine[] = [];
  let i = 0;
  let j = 0;
  while (i < oldLines.length && j < newLines.length) {
    if (oldLines[i] === newLines[j]) {
      lines.push({ op: "=", text: oldLines[i] });
      i += 1;
      j += 1;
    } else if (table[i + 1][j] >= table[i][j + 1]) {
      lines.push({ op: "-", text: oldLines[i] });
      i += 1;
    } else {
      lines.push({ op: "+", text: newLines[j] });
      j += 1;
    }
  }
  while (i < oldLines.length) {
    lines.push({ op: "-", text: oldLines[i] });
    i += 1;
  }
  while (j < newLines.length) {
    lines.push({ op: "+", text: newLines[j] });
    j += 1;
  }
  return lines;
}

export function diffStat(lines: DiffLine[]): { add: number; del: number } {
  return {
    add: lines.filter((line) => line.op === "+").length,
    del: lines.filter((line) => line.op === "-").length,
  };
}

export interface FocusedDiff {
  segments: FocusedDiffSegment[];
  totalChanged: number;
  omitted: number;
  contextLines: number;
}

export interface FocusedDiffChangedSegment {
  kind: "changed";
  id: string;
  lines: DiffLine[];
}

export interface FocusedDiffContextSegment {
  kind: "context";
  id: string;
  lines: DiffLine[];
  count: number;
}

export type FocusedDiffSegment = FocusedDiffChangedSegment | FocusedDiffContextSegment;

/**
 * 悬浮预览的聚焦 diff：保留增删行，并把连续未改动行归并成可展开的上下文功能项。
 * 过长时只截断改动行；截断位置之前紧邻的上下文仍会保留，避免改动块悬空。
 */
export function focusedDiffLines(oldText: string, newText: string, maxLines = 24): FocusedDiff {
  const all = diffLines(oldText, newText);
  const runs: Array<{ kind: "changed" | "context"; lines: DiffLine[] }> = [];
  for (const line of all) {
    const kind = line.op === "=" ? "context" : "changed";
    const last = runs[runs.length - 1];
    if (last?.kind === kind) last.lines.push(line);
    else runs.push({ kind, lines: [line] });
  }

  const limit = Math.max(0, Math.floor(maxLines));
  const includedByRun = new Map<number, number>();
  let remaining = limit;
  let totalChanged = 0;
  let includedChanged = 0;
  let lastIncludedRun = -1;
  runs.forEach((run, index) => {
    if (run.kind !== "changed") return;
    totalChanged += run.lines.length;
    if (remaining <= 0) return;
    const take = Math.min(remaining, run.lines.length);
    includedByRun.set(index, take);
    includedChanged += take;
    remaining -= take;
    lastIncludedRun = index;
  });

  const segments: FocusedDiffSegment[] = [];
  let contextLines = 0;
  let segmentIndex = 0;
  const pushContext = (lines: DiffLine[]): void => {
    const last = segments[segments.length - 1];
    if (last?.kind === "context") {
      last.lines.push(...lines);
      last.count = last.lines.length;
    } else {
      segments.push({
        kind: "context",
        id: `context-${segmentIndex++}`,
        lines: [...lines],
        count: lines.length,
      });
    }
    contextLines += lines.length;
  };

  if (lastIncludedRun >= 0) {
    const trailingContext = runs[lastIncludedRun + 1]?.kind === "context" ? lastIncludedRun + 1 : lastIncludedRun;
    for (let index = 0; index <= trailingContext; index += 1) {
      const run = runs[index];
      if (run.kind === "context") {
        pushContext(run.lines);
        continue;
      }
      const take = includedByRun.get(index) ?? 0;
      if (take > 0) {
        segments.push({
          kind: "changed",
          id: `changed-${segmentIndex++}`,
          lines: run.lines.slice(0, take),
        });
      }
    }
  }

  return {
    segments,
    totalChanged,
    omitted: Math.max(0, totalChanged - includedChanged),
    contextLines,
  };
}

/** 聚焦预览中每个未改动上下文分组独立开合；返回新 Set，避免修改 React state。 */
export function toggleFocusedContext(current: ReadonlySet<string>, id: string): Set<string> {
  const next = new Set(current);
  if (next.has(id)) next.delete(id);
  else next.add(id);
  return next;
}

/** 管理页标签承载的产物详情快照（nonce 让同一组文件也能打开多个独立详情页）。 */
export interface ArtifactPageRequest {
  products: ProductFile[];
  activePath: string;
  nonce: number;
}

/** 产物：file_write 类工具结果里的 diff 标记 → 文件卡片数据。 */
export function collectProducts(timeline: TimelineStep[]): ProductFile[] {
  const products = new Map<string, ProductFile>();
  for (const step of timeline) {
    if (step.kind !== "tool" || !step.result) continue;
    const { diff } = parseDiffResult(step.result);
    if (!diff || diff.oldText === diff.newText) continue;
    const previous = products.get(diff.path);
    const oldText = previous?.oldText ?? diff.oldText;
    const lines = diffLines(oldText, diff.newText);
    const stat = diffStat(lines);
    const checkpointId = diff.checkpointId ?? previous?.checkpointId;
    products.set(diff.path, {
      path: diff.path,
      label: diff.path.split(/[\\/]/).pop() ?? diff.path,
      ...stat,
      oldText,
      newText: diff.newText,
      ...(checkpointId ? { checkpointId } : {}),
    });
  }
  return [...products.values()];
}

export interface ProductSummary {
  totalAdd: number;
  totalDel: number;
  ordered: ProductFile[];
  featured: ProductFile[];
  hiddenCount: number;
}

/** 产物汇总：按改动量挑核心文件；其余保持稳定顺序并折叠。 */
export function summarizeProducts(products: ProductFile[], featuredCount = 3): ProductSummary {
  const ranked = products
    .map((product, index) => ({ product, index, score: product.add + product.del }))
    .sort((a, b) => b.score - a.score || a.index - b.index)
    .map((entry) => entry.product);
  const limit = Math.max(0, Math.floor(featuredCount));
  const featured = ranked.slice(0, limit);
  return {
    totalAdd: products.reduce((sum, product) => sum + product.add, 0),
    totalDel: products.reduce((sum, product) => sum + product.del, 0),
    ordered: ranked,
    featured,
    hiddenCount: Math.max(0, ranked.length - featured.length),
  };
}

export interface ReferenceGroups {
  files: { path: string; label: string }[];
  urls: { url: string; label: string }[];
}

/** 参考内容：file_read 的路径、browser_navigate/web_fetch 的网址（去重保序）。 */
export function collectReferences(timeline: TimelineStep[]): ReferenceGroups {
  const files: { path: string; label: string }[] = [];
  const urls: { url: string; label: string }[] = [];
  const seenFiles = new Set<string>();
  const seenUrls = new Set<string>();
  for (const step of timeline) {
    if (step.kind !== "tool") continue;
    const name = step.name;
    const detail = step.detail ?? "";
    if (/^(file_read|file_write|file_list)$/i.test(name) && detail) {
      if (!seenFiles.has(detail)) {
        seenFiles.add(detail);
        files.push({ path: detail, label: detail.split(/[\\/]/).pop() ?? detail });
      }
    }
    if (/browser_navigate|web_fetch|browser_snapshot/i.test(name)) {
      const url = /^https?:\/\//i.test(detail) ? detail : (/https?:\/\/[^\s"'<>)\]]+/.exec(step.result ?? "")?.[0] ?? "");
      if (url && !seenUrls.has(url)) {
        seenUrls.add(url);
        try {
          urls.push({ url, label: new URL(url).hostname });
        } catch {
          urls.push({ url, label: url });
        }
      }
    }
  }
  return { files, urls };
}
