/** 本地预览页与标签专用源文件 URL 的登记辅助。 */
import path from "node:path";
import { pathToFileURL } from "node:url";
import type { BrowserHostDeps } from "./browserHostTypes.js";

export function previewAssetUrls(pageUrl: string, assets?: string[]): string[] {
  return [...new Set(
    (assets ?? [])
      .map((asset) => pathToFileURL(path.resolve(asset)).href)
      .filter((asset) => asset !== pageUrl),
  )];
}

export function notifyLocalPreview(
  deps: BrowserHostDeps,
  webContentsId: number,
  pageUrl: string,
  assets: string[] | undefined,
  active: boolean,
): void {
  deps.onLocalPreview?.(webContentsId, pageUrl, active);
  for (const asset of assets ?? []) deps.onLocalPreview?.(webContentsId, asset, active);
}
