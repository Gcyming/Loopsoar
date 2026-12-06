/**
 * 工作区（"项目"）列表。
 *
 * 为什么移动端也需要工作区：对话抽屉要按项目分组，否则几个月后是一长串无差别会话；
 * 而工具执行的目录边界本来就是「一个根」，把根下的子目录当作项目，
 * 既不破坏 sandbox 的 fail-closed 边界（所有路径仍在根内），又给了用户组织维度。
 *
 * 约定：
 *   · id "default" 代表根目录本身（旧会话没有 workspaceId 时也归到这里）；
 *   · 其它 id 是相对根的路径，用 "/" 分隔。一层子目录的 id 就是目录名（与历史数据一致），
 *     更深的目录（用户在系统文件管理器里选中的）是 "a/b" 这样的相对路径；
 *   · 目录被删了也保留在列表里（exists=false），否则会话会「失去归属」而消失。
 *
 * 登记表：<dataDir>/workspaces.json —— 一个「相对根的路径」字符串数组。
 * 为什么需要它：系统目录选择器（ACTION_OPEN_DOCUMENT_TREE）还可能选中根下更深一层
 * 或者原本空着的目录，光靠 readdir 扫一层是看不见的；把选过的路径记下来，
 * 重启后仍在列表里，而不用每次 list 都去遍历整棵树。
 */
import fs from "node:fs";
import path from "node:path";

export interface WorkspaceInfo {
  id: string;
  name: string;
  /** 绝对路径（= 该会话的工作根）。 */
  path: string;
  exists: boolean;
  /** 该工作区的会话数（由调用方填充）。 */
  sessionCount?: number;
}

export const DEFAULT_WORKSPACE_ID = "default";

const NAME_RE = /^[\p{L}\p{N}][\p{L}\p{N} ._-]{0,39}$/u;
const REGISTRY_FILE = "workspaces.json";

/** 传给 400 的错误：调用方（HTTP 层）直接取 statusCode 决定响应码。 */
function badRequest(message: string): Error {
  return Object.assign(new Error(message), { statusCode: 400 });
}

/**
 * 任意写法的相对路径 → 规范化的 "/" 分隔相对路径。
 * 越界（含 ".."）、空串一律返回 ""，由调用方当作「无效登记」丢弃。
 */
function toPosixRelative(raw: string): string {
  const unified = raw.trim().replace(/\\/g, "/");
  const parts: string[] = [];
  for (const part of unified.split("/")) {
    if (part === "" || part === ".") continue;
    if (part === "..") return "";
    parts.push(part);
  }
  return parts.join("/");
}

/** 把 id（"/" 分隔的相对路径）还原成绝对路径；越界返回 null。 */
function resolveInside(rootDir: string, id: string): string | null {
  if (!id || id === DEFAULT_WORKSPACE_ID) return null;
  const relative = toPosixRelative(id);
  if (!relative) return null;
  const target = path.resolve(rootDir, relative);
  if (target === rootDir) return null;
  if (!target.startsWith(rootDir + path.sep)) return null;
  return target;
}

export class WorkspaceStore {
  private readonly rootDir: string;
  private readonly registryPath: string;
  /** 已登记的相对路径（"/" 分隔，去重、去越界）。 */
  private registered: string[];

  constructor(rootDir: string, dataDir: string) {
    this.rootDir = path.resolve(rootDir);
    this.registryPath = path.join(path.resolve(dataDir), REGISTRY_FILE);
    this.registered = this.readRegistry();
  }

  /**
   * 读登记表。
   * 坏文件（手改坏了、写到一半掉电）不该让整个工作区列表炸掉：
   * 一律当作「还没有登记过」，下次 add 再覆盖写入。
   */
  private readRegistry(): string[] {
    let parsed: unknown;
    try {
      parsed = JSON.parse(fs.readFileSync(this.registryPath, "utf8"));
    } catch {
      return [];
    }
    const list = Array.isArray(parsed) ? parsed : [];
    const out: string[] = [];
    for (const item of list) {
      if (typeof item !== "string") continue;
      const relative = toPosixRelative(item);
      if (!relative) continue;
      if (out.includes(relative)) continue;
      out.push(relative);
    }
    return out;
  }

  private writeRegistry(): void {
    fs.mkdirSync(path.dirname(this.registryPath), { recursive: true });
    fs.writeFileSync(this.registryPath, JSON.stringify(this.registered, null, 2) + "\n", "utf8");
  }

  /** 默认 + 根下一层子目录 ∪ 登记表（按 id 去重；登记项即使不是直接子目录也列出）。 */
  list(): WorkspaceInfo[] {
    const items: WorkspaceInfo[] = [
      { id: DEFAULT_WORKSPACE_ID, name: "默认", path: this.rootDir, exists: true },
    ];
    const seen = new Set<string>([DEFAULT_WORKSPACE_ID]);

    let entries: fs.Dirent[] = [];
    try {
      entries = fs.readdirSync(this.rootDir, { withFileTypes: true });
    } catch {
      entries = [];
    }
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      if (entry.name.startsWith(".")) continue;
      if (seen.has(entry.name)) continue;
      seen.add(entry.name);
      items.push({
        id: entry.name,
        name: entry.name,
        path: path.join(this.rootDir, entry.name),
        exists: true,
      });
    }

    for (const relative of this.registered) {
      if (seen.has(relative)) continue;
      const absolute = resolveInside(this.rootDir, relative);
      if (!absolute) continue;
      seen.add(relative);
      items.push({
        id: relative,
        name: path.basename(absolute),
        path: absolute,
        exists: isDirectory(absolute),
      });
    }
    return items;
  }

  /**
   * 登记一个「已经存在的目录」为工作区（系统目录选择器的落点）。
   *
   * 与 create() 的分工：create 是「按名字在根下新建」，add 是「把已有目录挂进来」。
   * 校验三条：必须在根内（不能借登记表逃出 sandbox 边界）、不能是根本身、必须是目录。
   * 目录不存在直接报错而不是先登记再显示 exists=false——登记的是用户刚点选的目录，
   * 点了却不存在说明解析错了，悄悄记下来只会让用户下次看到一条点不开的空条目。
   */
  add(rawPath: string): WorkspaceInfo {
    const trimmed = rawPath.trim();
    if (!trimmed) throw badRequest("缺少目录路径");
    const absolute = path.resolve(trimmed);
    if (absolute === this.rootDir) throw badRequest("根目录已是默认工作区，不需要重复登记");
    if (!absolute.startsWith(this.rootDir + path.sep)) {
      throw badRequest("目录不在工作区根内：" + absolute);
    }
    let stat: fs.Stats;
    try {
      stat = fs.statSync(absolute);
    } catch {
      throw badRequest("目录不存在：" + absolute);
    }
    if (!stat.isDirectory()) throw badRequest("不是目录：" + absolute);

    const relative = toPosixRelative(path.relative(this.rootDir, absolute));
    if (!relative) throw badRequest("目录不在工作区根内：" + absolute);
    if (!this.registered.includes(relative)) {
      this.registered.push(relative);
      this.writeRegistry();
    }
    return { id: relative, name: path.basename(absolute) || relative, path: absolute, exists: true };
  }

  /**
   * 建工作区。名字直接当目录名，所以必须先校验：
   * 允许中文（用户真的会用中文命名项目），但拒绝分隔符与 ".."。
   */
  create(rawName: string): WorkspaceInfo {
    const name = rawName.trim();
    if (!NAME_RE.test(name)) {
      throw Object.assign(new Error("工作区名不合法（不能含路径分隔符，最长 40 字）"), { statusCode: 400 });
    }
    if (name === DEFAULT_WORKSPACE_ID) {
      throw Object.assign(new Error("该名字被保留"), { statusCode: 400 });
    }
    const target = path.join(this.rootDir, name);
    const root = this.rootDir;
    const resolved = path.resolve(target);
    if (resolved !== root && !resolved.startsWith(root + path.sep)) {
      throw Object.assign(new Error("工作区路径越界"), { statusCode: 400 });
    }
    fs.mkdirSync(resolved, { recursive: true });
    return { id: name, name, path: resolved, exists: true };
  }

  /** 会话工作根：未知/缺失一律回落到根目录（不抛错，避免一条坏 meta 让会话打不开）。 */
  pathOf(id: string | undefined): string {
    if (!id || id === DEFAULT_WORKSPACE_ID) return this.rootDir;
    const target = resolveInside(this.rootDir, id);
    if (!target) return this.rootDir;
    if (isDirectory(target)) return target;
    // 目录没了：回落到根，而不是让会话报错
    return this.rootDir;
  }
}

function isDirectory(target: string): boolean {
  try {
    return fs.statSync(target).isDirectory();
  } catch {
    return false;
  }
}
