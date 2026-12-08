/**
 * 文件改动的内嵌标记（与桌面壳同一条协议）。
 *
 * 为什么用"结果里塞 base64 标记"而不是单独的产物接口：工具结果本来就要回灌给模型、
 * 也要落进事件日志；把 diff 附在同一条结果里，UI 才能把「哪一步写了哪个文件」
 * 与时间线对齐。标记在渲染前会被剥掉（stripDiffMarkers），模型不会看到它。
 *
 * 格式与 packages/shell/src/main/fileTools.ts 完全一致：
 *   [__loops_diff__]base64({path,oldText,newText})[/__loops_diff__]
 */
const DIFF_OPEN = "[__loops_diff__]";
const DIFF_CLOSE = "[/__loops_diff__]";

export interface FileDiffPayload {
  path: string;
  oldText: string;
  newText: string;
}

/** 改动文本上限：超过就只给统计，不塞进事件日志（几 MB 的 diff 会把日志撑爆）。 */
const MAX_DIFF_CHARS = 60_000;

export function encodeDiffMarker(diff: FileDiffPayload): string {
  return DIFF_OPEN + Buffer.from(JSON.stringify(diff), "utf8").toString("base64") + DIFF_CLOSE;
}

/** 文本太大时退回普通摘要（宁可少一个 diff 卡片，也不要把日志写爆）。 */
export function diffMarkerOrEmpty(diff: FileDiffPayload): string {
  if (diff.oldText.length + diff.newText.length > MAX_DIFF_CHARS) return "";
  return encodeDiffMarker(diff);
}
