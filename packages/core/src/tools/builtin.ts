/**
 * 内置工具最小集（§4.3 S4）
 * 仅注册 file_read；其余后续阶段补
 */
import { z } from "zod";
import { ToolRegistry } from "./registry.js";
import type { LoopsoarPlatform } from "../platform/types.js";
import type { ToolContext, ToolResult } from "./registry.js";

export function registerBuiltinMinimal(registry: ToolRegistry, platform: LoopsoarPlatform): void {
  registry.register({
    name: "file_read",
    description: "读取文件内容（支持分页 offset/limit）",
    permissions: { read: true },
    concurrencySafe: true,
    maxResultChars: 20_000,
    schema: z.object({
      path: z.string().min(1),
      offset: z.number().int().min(0).optional(),
      limit: z.number().int().min(1).max(100_000).optional(),
    }),
    execute: async (ctx: ToolContext): Promise<ToolResult> => {
      try {
        const params = ctx.params as { path?: string; offset?: number; limit?: number };
        const p = typeof params?.path === "string" ? params.path.trim() : "";
        if (!p) return { ok: false, content: "[错误] 缺少 path 参数" };
        // 图片按 UTF-8 读只会得到二进制乱码，模型会误以为「内容坏了」。直接给可执行的下一步。
        if (/\.(png|jpe?g|webp|gif|bmp|ico)$/i.test(p)) {
          return {
            ok: false,
            content:
              "[提示] 这是图片文件，file_read 只能读文本。请用 browser_screenshot 截图后查看（需要模型支持视觉），" +
              "或请用户把图片作为附件发送；设置·通用里可确认「图片输入」已开启。",
          };
        }
        const content = await platform.fs.readFileUtf8(p);
        // 模型偶尔传负数/NaN/小数：执行前归一，避免 slice 反向截取或返回空段。
        const rawOffset = Number(params?.offset ?? 0);
        const rawLimit = Number(params?.limit ?? content.length);
        const offset = Number.isFinite(rawOffset) && rawOffset > 0 ? Math.floor(rawOffset) : 0;
        const limit = Number.isFinite(rawLimit) && rawLimit > 0 ? Math.floor(rawLimit) : content.length;
        const sliced = content.slice(offset, offset + limit);
        return { ok: true, content: sliced };
      } catch (e: any) {
        return { ok: false, content: `[错误] ${e?.message ?? e}` };
      }
    },
  });
}
