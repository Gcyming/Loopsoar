/**
 * 图片附件读取（宿主侧）。
 *
 * 为什么必须在宿主做：网页拿不到文件字节（只有 File 对象），而模型要的是 base64。
 * 手机上图片来自两处——工作区文件、以及原生选择器复制到缓存的副本；两处都要能读。
 */
import fs from "node:fs";
import path from "node:path";

const MIME_BY_EXT: Record<string, string> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".gif": "image/gif",
};

/** 单张上限 8MB：base64 后约 11MB，再多上游会直接拒。 */
const MAX_BYTES = 8 * 1024 * 1024;

export interface AttachmentRoots {
  workspaceRoot: string;
  dataDir: string;
}

export function readImageAttachment(
  roots: AttachmentRoots,
  filePath: string,
): { mime: string; base64: string } | { error: string } | null {
  const ext = path.extname(filePath).toLowerCase();
  const mime = MIME_BY_EXT[ext];
  // 只接受图片扩展名：把任意文件当 base64 塞进多模态 part，上游只会回
  // "invalid image"，用户看不出是自己选错了文件。
  if (!mime) return { error: "不是支持的图片格式（png/jpg/webp/gif）" };
  const resolved = path.resolve(filePath);
  // 路径必须落在工作区或数据目录内：附件路径来自文本（模型/前端），
  // 不加这层它就成了"任意文件读取器"。
  const allowed = [roots.workspaceRoot, roots.dataDir].some(
    (root) => resolved === root || resolved.startsWith(root + path.sep),
  );
  if (!allowed) return { error: "只能附加工作区或数据目录内的图片" };
  try {
    const stat = fs.statSync(resolved);
    if (!stat.isFile()) return { error: "不是文件" };
    if (stat.size > MAX_BYTES) return { error: "图片超过 8MB" };
    return { mime, base64: fs.readFileSync(resolved).toString("base64") };
  } catch {
    return { error: "读不到这个文件" };
  }
}
