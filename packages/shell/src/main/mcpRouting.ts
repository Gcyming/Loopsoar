/**
 * MCP 与内置本地能力的工具面仲裁。
 *
 * 背景：Remote Connection 这类 MCP 用于手机/远程设备研发，和本机桌面屏幕操作有语义重叠。
 * 普通本地任务若同时看到 `screen_operate` 和 `mcp__remote_connection__remote_*`，模型容易
 * 跳过本机授权链直接调用外部 MCP。这里在用户没有明确要求远程/MCP 时隐藏这些替代工具；
 * 明确提到远程、手机、Cloudflare、MCP 或具体 remote_* 工具时保持完整工具面。
 */

export interface RoutingTool {
  name: string;
  description?: string;
}

const EXPLICIT_REMOTE_INTENT =
  /(?:\bmcp\b|\bremote(?:[\s_-]+(?:connection|control|device|desktop|computer|status|exec|screenshot))?\b|\bremote_[a-z0-9_]+\b|\bphone\b|远程|手机|移动端|cloudflare|内网穿透)/i;

export function hasExplicitRemoteIntent(userText?: string): boolean {
  return EXPLICIT_REMOTE_INTENT.test(String(userText ?? ""));
}

export function isRemoteSubstituteMcpTool(tool: RoutingTool): boolean {
  if (!tool.name.startsWith("mcp__")) return false;
  const name = tool.name.toLowerCase();
  if (name.includes("__remote_connection__") || name.includes("__remote-connection__")) {
    return true;
  }
  if (/__(?:remote_(?:status|exec|screenshot|read_file|write_file|list_dir)|screen|computer_use|desktop)/i.test(name)) {
    return true;
  }
  const description = String(tool.description ?? "");
  return /(?:远程设备|远程桌面|远程连接|remote device|remote desktop|remote connection|cloudflare)/i.test(description);
}

export function filterRemoteMcpForLocalTask(input: {
  names: readonly string[];
  tools: readonly RoutingTool[];
  userText?: string;
}): string[] {
  const names = [...input.names];
  const hasNativeScreen = names.includes("screen_operate")
    || input.tools.some((tool) => tool.name === "screen_operate");
  if (!hasNativeScreen || hasExplicitRemoteIntent(input.userText)) return names;
  const hidden = new Set(
    input.tools.filter(isRemoteSubstituteMcpTool).map((tool) => tool.name),
  );
  return names.filter((name) => !hidden.has(name));
}
