/**
 * 浏览器请求守卫的**本地预览白名单**与**守卫安装**（从 electronBrowser.ts 抽出）。
 *
 * 为什么单独成文件：electronBrowser.ts 触到模块体量预算，而「哪些 file:/data: 能放行」
 * 是文档预览能不能显示的唯一开关，独立成文件才便于被单独审阅与回归。
 * 装配方（electronBrowser.ts）只负责调用；这里负责判定与安装。
 */
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  browserRequestHost,
  createBrowserRequestChecker,
  createBrowserRequestPolicy,
  isAgentTabWebContents,
  shouldBlockAgentLoopback,
} from "./browserRequestGuard.js";
import { defaultResolveIps, isTabNavigationAllowedOrInternal } from "./browserNavigationAllowlist.js";
import { SESSION_PARTITION } from "../shared/brand.js";

/**
 * 本地文档预览专用分区（**不带 `persist:` 前缀 = 内存态**，每次启动干净）。
 *
 * 为什么预览必须换分区（用户 m04134：「办公文档又无法加载了」/ 上一轮「PDF 白屏」）：
 * 持久分区 `SESSION_PARTITION` 会累积 Chromium 的插件/缓存/设置状态，一旦里面的
 * PDF 查看器状态坏掉，同一份好 PDF 就只剩查看器外壳、正文全白——实测同一 PDF 在
 * 该持久分区里渲染方差 0（纯白），在一个全新分区里方差 7948（正常），换分区即恢复。
 * 预览页不登录、不带 Cookie、不需要历史，用内存分区既绕开累积污染，也不会残留垃圾。
 */
export const PREVIEW_PARTITION = "loopsoar-preview";

/**
 * 已装过守卫的分区名集合：现在有「网页分区」和「预览分区」两个，各自只装一次。
 *
 * `onBeforeRequest` 是「追加监听」语义，重复注册会让同一个请求被判定多次，
 * 且没有任何 API 能单独移除——所以必须在进程内按分区只装一次。
 */
const guardedPartitions = new Set<string>();

/** URL → 持有该资源的预览 webContents。按标签独立计数，同一文件多开不会互相注销。 */
const localPreviewRegistrations = new Map<string, Set<number>>();

/** 登记/注销一个预览页（BrowserHost 打开或替换预览标签时调用）。 */
export function markLocalPreview(webContentsId: number, url: string, active: boolean): void {
  if (active) {
    const owners = localPreviewRegistrations.get(url) ?? new Set<number>();
    owners.add(webContentsId);
    localPreviewRegistrations.set(url, owners);
    return;
  }
  const owners = localPreviewRegistrations.get(url);
  if (!owners) return;
  owners.delete(webContentsId);
  if (owners.size === 0) localPreviewRegistrations.delete(url);
}

export function isLocalPreviewRegistered(url: string, webContentsId: number): boolean {
  return localPreviewRegistrations.get(url)?.has(webContentsId) === true;
}

/**
 * 自家预览缓存目录（office 转换产物 / 任意文件预览页）。
 *
 * 白名单按**目录**判定而不是 webContentsId：Chromium 的 PDF 查看器由独立扩展进程
 * 发起数据请求，webContentsId 与打开它的标签不同，按 id 匹配永远命不中。
 * 目录外的 file: 依旧被拦，所以这仍然是 fail-closed。
 */
const OWN_PREVIEW_DIRS = ["office-preview", "local-preview"] as const;

/**
 * 应用自造的 data: 预览页标记（documentRuntime 的「正在准备」页与「预览失败」页）。
 *
 * 为什么不用「所有 data:text/html 都放行」：那会把任意 data: 主导航也放进来，
 * 白名单就不再是 fail-closed 了。这里要求 URL 里带一个只有主进程会写进去的属性名——
 * 网页自身无法伪造顶层 data: 导航（Chromium 从 60 起就禁止网页导航到 data:），
 * 所以「带标记」等价于「这个页面是我们生成的」。
 */
const PREVIEW_DATA_MARKER = "data-loopsoar-preview";

/**
 * 该 file:// URL 是否落在自家预览缓存目录内。
 *
 * 优先用调用方传入的 dataDir（与写侧完全一致）；未传时才回落到 userData ——
 * 受限会话里 userData 可能被降级到别处，回落只是兜底而不是主路径。
 */
export function isOwnPreviewFile(rawUrl: string, dataDir?: string, userDataDir?: string): boolean {
  let file: string;
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== "file:") return false;
    file = path.resolve(fileURLToPath(parsed));
  } catch {
    return false;
  }
  const normalized = path.normalize(file).toLowerCase();
  const roots: string[] = [];
  if (dataDir) roots.push(dataDir);
  if (userDataDir) roots.push(userDataDir);
  for (const root of roots) {
    for (const dir of OWN_PREVIEW_DIRS) {
      const prefix = path.normalize(path.join(root, dir) + path.sep).toLowerCase();
      // Windows 大小写不敏感：大小写不同不该绕过白名单
      if (normalized.startsWith(prefix)) return true;
    }
  }
  return false;
}

/**
 * 请求守卫的**第一段**判定（抽成纯函数以便单测；顺序本身就是被回归的对象）。
 *
 * 顺序为什么关键（用户 2026-12-13 反馈文档报 ERR_BLOCKED_BY_CLIENT）：
 *   `file:` / `data:` 不在标签导航白名单里。若先跑「主导航协议拦截」，
 *   已登记的预览页会先被 cancel，白名单永远执行不到 —— 机制写了却等于不存在。
 */
export type EarlyRequestDecision = { kind: "allow" } | { kind: "cancel" } | { kind: "continue" };

export function decideEarlyRequest(input: {
  url: string;
  webContentsId: number;
  resourceType?: string;
  /** 是否是我们自己登记过的预览页（webContentsId + URL 双重命中）。 */
  isRegisteredPreview: (url: string, webContentsId: number) => boolean;
  /** 本地文件接管（拖入 file:// 时交给壳层开预览）；返回 true 表示已接管。 */
  onLocalFileRequest?: (webContentsId: number, url: string) => boolean;
  /**
   * 是否落在**自家预览缓存目录**内的文件。
   *
   * 为什么这条比「已登记 webContentsId」更可靠：Chromium 内置 PDF 查看器把
   * PDF 数据请求交给独立的扩展进程，Electron 上报的 webContentsId 是那个进程的，
   * 与打开标签的 id 对不上 —— 于是「按 id 精确匹配」的白名单永远命不中，
   * PDF 数据取不到，界面只剩查看器的空壳（工具栏在、内容全白）。
   * 改成按**目录**判定：只有 <dataDir>/office-preview 与 local-preview 里的文件放行，
   * 其余 file: 仍被拦，fail-closed 不变。
   */
  isOwnPreviewFile?: (url: string) => boolean;
}): EarlyRequestDecision {
  const url = String(input.url ?? "");
  const isLocalScheme = url.startsWith("file://") || url.startsWith("data:");
  // 应用自造的 data: 预览页（Office 转换进度页 / 预览失败说明页 / 任意文件信息页）：
  // 它们由主进程用 `data:text/html;charset=utf-8,` + encodeURIComponent 拼出来，
  // 没有网络来源、也读不到任何本地文件，是纯静态说明页。
  //
  // 为什么必须单独放行（用户 m04134 截图：请求被拦截 + ERR_BLOCKED_BY_CLIENT）：
  // 「主导航协议拦截」的白名单只有 http/https/ws/wss，data: 一律被 cancel。于是
  // 「正在准备「第三章 模拟调制系统」」这个进度页根本显示不出来，用户看到的是
  // Chromium 的「请求被拦截 这次访问被安全策略或广告拦截规则拦下」——文档看起来
  // 就是「加载失败」。而「已登记 webContentsId + URL」那条路对它不可靠：登记发生在
  // loadURL 之前，靠 id 精确匹配在 WebContentsView 里并不稳定。
  // 放行条件收得很紧：必须是主框架 + 必须带只有主进程会写的预览页标记。
  if (
    url.startsWith("data:text/html") &&
    url.includes(PREVIEW_DATA_MARKER) &&
    (input.resourceType === "mainFrame" || input.resourceType === undefined)
  ) {
    return { kind: "allow" };
  }
  if (isLocalScheme) {
    if (input.isRegisteredPreview(url, input.webContentsId)) return { kind: "allow" };
    // 自家预览目录内的文件：PDF 查看器/图片预览的数据请求都要经过这里
    if (url.startsWith("file://") && input.isOwnPreviewFile?.(url) === true) return { kind: "allow" };
    // Chromium 对网页里拖入的 file:// 可能直接拦在渲染层，完全不给 will-navigate；
    // 在请求守卫这一层再兜底一次，接管成功后取消原始本地导航。
    if (input.onLocalFileRequest?.(input.webContentsId, url) === true) return { kind: "cancel" };
  }
  // 兜底（用户 m04220）：自定义协议（bitbrowser:// 等）一旦交给系统，Windows 会弹
  // 「没有可打开此链接的应用」。will-navigate 之外再在请求层挡一次，双保险。
  // Chromium 内部协议（内置 PDF 查看器 chrome-extension://<id>/<guid> 子框架）必须放行。
  if (!isTabNavigationAllowedOrInternal(url) && input.resourceType === "mainFrame") return { kind: "cancel" };
  return { kind: "continue" };
}

/** 装守卫需要的装配参数（ElectronBrowserHostOptions 的子集，避免这里反向依赖装配文件）。 */
export interface RequestGuardOptions {
  allowLoopback?: boolean;
  isAdBlockEnabled?: () => boolean;
  resolveIps?: (host: string) => Promise<string[]>;
  /**
   * 查询 URL 经哪条代理路线（Chromium `session.resolveProxy` 的返回值）。
   * 缺省直接取 `partitionSession.resolveProxy`；经代理的请求跳过本地 DNS 私网校验，
   * 避免系统代理 + Fake-IP DNS（198.18.0.0/15 占位地址）把整站误拦成 ERR_BLOCKED_BY_CLIENT。
   */
  resolveProxy?: (url: string) => Promise<string>;
  dataDir?: string;
  /** `app.getPath("userData")` 的回落根（未传 dataDir 时兜底；由装配方注入，本模块不碰 electron）。 */
  userDataDir?: string;
  onLocalFileRequest?: (webContentsId: number, url: string) => boolean;
}

/**
 * 给浏览器 session 装一次出网守卫（两阶段：同步 URL 策略 → 异步 DNS 校验）。
 * 失败路径一律 cancel（fail-closed）；日志只打 host，避免把完整 URL 的敏感查询参数写进日志。
 */
export function installBrowserRequestGuard(
  partitionName: string,
  partitionSession: Electron.Session,
  options: RequestGuardOptions,
): void {
  // 用分区名而不是 storagePath 作 key：内存分区（预览分区）没有 storagePath，取出来是空串，
  // 直接当 key 会让第二个内存分区被误判成「已装过」而漏装守卫。
  const guardKey = partitionName || "unknown-partition";
  if (guardedPartitions.has(guardKey)) return;
  guardedPartitions.add(guardKey);

  const adBlock = () => options.isAdBlockEnabled?.() ?? true;
  // 代理路线解析：优选用注入的（测试桩），否则用 Electron 该分区的 resolveProxy（跟随系统代理）。
  // 旧桩对象没有 resolveProxy 时保持 undefined → 校验器退回纯本地 DNS 校验，行为与以前一致。
  const resolveProxy: RequestGuardOptions["resolveProxy"] =
    options.resolveProxy ??
    (typeof (partitionSession as { resolveProxy?: unknown }).resolveProxy === "function"
      ? (url: string) => partitionSession.resolveProxy(url)
      : undefined);
  const proxyOption = resolveProxy ? { resolveProxy } : {};
  // Agent 标签：严格策略（私网/回环都交给后面的 Agent 回环判定，保持 web_fetch 的 SSRF 钉扎）。
  const agentPolicy = createBrowserRequestPolicy({
    allowLoopback: options.allowLoopback,
    allowPrivateNetwork: false,
    adBlock,
  });
  const checkAgent = createBrowserRequestChecker({
    resolveIps: options.resolveIps ?? defaultResolveIps,
    policy: agentPolicy,
    ...proxyOption,
  });
  // 用户自己操作的标签：浏览器本来就该能打开内网站点（如 172.19.200.2、intranet）；
  // 只放开 RFC1918/ULA/link-local，云元数据等保留段仍拦截。
  const userPolicy = createBrowserRequestPolicy({
    allowLoopback: options.allowLoopback,
    allowPrivateNetwork: true,
    adBlock,
  });
  const checkUser = createBrowserRequestChecker({
    resolveIps: options.resolveIps ?? defaultResolveIps,
    policy: userPolicy,
    ...proxyOption,
  });

  partitionSession.webRequest.onBeforeRequest((details, callback) => {
    // Electron 要求每个请求恰好回调一次：用 finished 守卫防止「resolve 后 catch 又调一次」。
    let finished = false;
    const done = (response: { cancel?: boolean }): void => {
      if (finished) return;
      finished = true;
      try {
        callback(response);
      } catch {
        // 请求可能已随标签销毁而结束，忽略
      }
    };
    // 第一段：本地预览白名单 + 本地文件接管 + 主导航协议兜底（顺序敏感，见 decideEarlyRequest）。
    const early = decideEarlyRequest({
      url: details.url,
      webContentsId: Number((details as { webContentsId?: number }).webContentsId ?? -1),
      ...(details.resourceType ? { resourceType: details.resourceType } : {}),
      isRegisteredPreview: isLocalPreviewRegistered,
      ...(options.onLocalFileRequest ? { onLocalFileRequest: options.onLocalFileRequest } : {}),
      isOwnPreviewFile: (url) => isOwnPreviewFile(url, options.dataDir, options.userDataDir),
    });
    if (early.kind === "allow") {
      done({});
      return;
    }
    if (early.kind === "cancel") {
      done({ cancel: true });
      return;
    }
    const webContentsId = (details as { webContentsId?: number }).webContentsId;
    const isAgentTab = typeof webContentsId === "number" && isAgentTabWebContents(webContentsId);
    const check = isAgentTab ? checkAgent : checkUser;
    void check(details.url)
      .then((decision) => {
        // Agent 标签不得用浏览器绕过 SSRF 策略访问本机/回环服务（web_fetch 侧写死 allowLoopback:false）。
        // 显式 LOOPSOAR_ALLOW_LOOPBACK=1（E2E/本地开发）才放开；用户自己开的标签照常可以浏览 localhost。
        if (
          decision.action === "allow" &&
          shouldBlockAgentLoopback({
            webContentsId: (details as { webContentsId?: number }).webContentsId,
            url: details.url,
          })
        ) {
          console.warn(`[browser-guard] Agent 标签拒绝回环地址 host=${browserRequestHost(details.url)}`);
          done({ cancel: true });
          return;
        }
        if (decision.action === "allow") {
          done({});
          return;
        }
        // 日志只打 host（不带完整 URL 的查询参数）；广告拦截单独标注，便于排查误杀
        const tag = decision.kind === "adblock" ? " [adblock]" : "";
        console.warn(`[browser-guard]${tag} 拦截请求 host=${browserRequestHost(details.url)} reason=${decision.reason ?? "未说明"}`);
        done({ cancel: true });
      })
      .catch(() => done({ cancel: true }));
  });
}

/**
 * 一次性装好「网页分区 + 预览分区」两套守卫（装配方一行调用）。
 * `getSession` 由 electronBrowser.ts 注入（只有它和 index.ts 能 import electron，分层守卫钉死这一点）。
 */
export function installBrowserRequestGuards(
  options: RequestGuardOptions,
  getSession: (partition: string) => Electron.Session,
): void {
  installBrowserRequestGuard(SESSION_PARTITION, getSession(SESSION_PARTITION), options);
  installBrowserRequestGuard(PREVIEW_PARTITION, getSession(PREVIEW_PARTITION), options);
}
