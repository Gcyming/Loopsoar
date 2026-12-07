/**
 * 启动横幅。
 *
 * 单独成文件而不是塞在 server.ts 里：server.ts 已经贴着体量上限（只降不升），
 * 而"怎么把启动信息打给人看"与"怎么装配宿主"是两件事，没必要共用一个文件。
 *
 * 铁律：横幅里绝不出现 token / apiKey —— 它会进日志、进崩溃报告、被截图。
 */
import type { MobileHost, MobileHostAddress } from "./server.js";
import { describeMobileLlm } from "./llm.js";

export function formatMobileHostBanner(host: MobileHost, address: MobileHostAddress): string {
  return [
    "Loopsoar 移动端宿主已启动",
    "  " + address.url,
    "  数据目录 " + host.dataDir,
    "  工作区 " + host.workspaceRoot,
    "  工具 " + host.registry.list().length + " 个",
    "  配对码 " + host.auth.code + "（单次有效，配对后失效）",
    "  " + describeMobileLlm(host.llmInfo),
  ].join("\n");
}
