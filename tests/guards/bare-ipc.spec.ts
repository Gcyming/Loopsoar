/**
 * 守卫：裸 ipcMain.handle 只允许白名单例外。
 *
 * 受信通道必须经 handleTrusted（契约 manifest + 来源 + zod + 审计）。
 * 唯一例外是浏览器页 preload 的应用商店安装通道：发送帧来自网页而不是 loopsoar://，
 * 因此由 browserExtensionIpc.ts（从 index.ts 拆出的薄适配层）校验「发送者必须是浏览器标签页」。
 */
import { describe, expect, it } from "vitest";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";

const ROOT = path.resolve(__dirname, "../..");
const ALLOWED = new Set([
  "packages/shell/src/main/index.ts",
  "packages/shell/src/main/browserExtensionIpc.ts",
]);

function sourceFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      out.push(...sourceFiles(path.join(dir, entry.name)));
      continue;
    }
    if (/\.(ts|tsx)$/.test(entry.name)) out.push(path.join(dir, entry.name));
  }
  return out;
}

describe("守卫：裸 ipcMain.handle 白名单", () => {
  it("只有 index.ts 与 browserExtensionIpc.ts 允许注册非受信通道", () => {
    const hits = sourceFiles(path.join(ROOT, "packages/shell/src"))
      .flatMap((file) => {
        const relative = path.relative(ROOT, file).replaceAll("\\", "/");
        const text = readFileSync(file, "utf8");
        return [...text.matchAll(/ipcMain\.handle\(\s*["']([^"']+)["']/g)].map((match) => ({
          file: relative,
          channel: match[1],
        }));
      })
      .filter((hit) => !ALLOWED.has(hit.file));

    expect(hits, hits.map((hit) => `${hit.file}: ${hit.channel}`).join("\n")).toEqual([]);
    // 白名单文件里也只允许这一个例外通道（注入的 ipcMain / ipc 注册都算），不允许趁机再挂其他裸通道。
    const channels = sourceFiles(path.join(ROOT, "packages/shell/src/main"))
      .filter((file) => ALLOWED.has(path.relative(ROOT, file).replaceAll("\\", "/")))
      .flatMap((file) => [...readFileSync(file, "utf8").matchAll(/\.handle\(\s*["']([^"']+)["']/g)].map((m) => m[1]));
    expect(channels.filter((channel) => channel !== "loopsoar-browser:install-extension")).toEqual([]);
    expect(channels).toContain("loopsoar-browser:install-extension");
  });
});
