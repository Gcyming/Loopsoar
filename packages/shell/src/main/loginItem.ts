/**
 * 开机自启：把一个偏好变成操作系统级的启动项。
 *
 * 为什么单独一个文件、且只接受注入的 `app`：
 *   · 它改的是**操作系统**的启动项，不该藏在某个大装配文件里顺手做；
 *   · 需要可单测（假 app 断言调用参数），也需要"失败不打断启动"的语义；
 *   · `openAsHidden` 是关键：开机时直接进托盘，不弹主窗口——否则每次开机都被一个窗口糊脸。
 */
/** Electron 的 setLoginItemSettings 参数子集（只列我们用到的）。 */
export interface LoginItemSettings {
  openAtLogin: boolean;
  openAsHidden?: boolean;
  /** 可执行文件路径：**开发态必须显式给**，否则注册的是裸 electron.exe。 */
  path?: string;
  args?: string[];
}

export interface LoginItemApp {
  setLoginItemSettings(settings: LoginItemSettings): void;
  /**
   * 查询**特定条目**是否注册（Electron 支持传 path/args 来定位那一条）。
   * 只看布尔值是不够的：注册项存在但 args 变了（比如入口从目录改成 bundle 文件），
   * 布尔值仍是 true，于是永远不重写——坏条目会一直留在系统里。
   */
  getLoginItemSettings(options?: { path?: string; args?: string[] }): { openAtLogin: boolean };
}

export interface LoginItemOptions {
  /**
   * 开发态（未打包）要注册的启动参数。
   *
   * 不传的话 Electron 在 Windows 上只注册 process.execPath —— 开发时那是 electron.exe，
   * 开机拉起的是一个没有 app 路径的空白 Electron，表现为「自启了但什么都没发生」。
   * 打包态不需要（execPath 就是应用本身）。
   */
  path?: string;
  args?: string[];
}

export interface LoginItemResult {
  ok: boolean;
  /** 应用后的真实状态（以系统读回为准，不相信自己的入参）。 */
  openAtLogin: boolean;
  changed: boolean;
  error?: string;
}

export function applyLaunchAtLogin(app: LoginItemApp, enabled: boolean, options: LoginItemOptions = {}): LoginItemResult {
  try {
    // 按具体条目探测：args 变了就是「这一条还没注册」，而不是「已经开着」。
    const probe = options.path ? { path: options.path, ...(options.args ? { args: options.args } : {}) } : undefined;
    const before = app.getLoginItemSettings(probe).openAtLogin === true;
    if (before === enabled) return { ok: true, openAtLogin: before, changed: false };
    app.setLoginItemSettings({
      openAtLogin: enabled,
      openAsHidden: enabled,
      // 开启与关闭都带上同样的 path/args：Windows 靠它认出"要删哪一条"，不带会删不掉。
      ...(options.path ? { path: options.path } : {}),
      ...(options.args && options.args.length > 0 ? { args: options.args } : {}),
    });
    const after = app.getLoginItemSettings(probe).openAtLogin === true;
    return { ok: true, openAtLogin: after, changed: after !== before };
  } catch (err) {
    // 自启是旁路能力：注册表被策略锁死 / 开发态没有安装包，都不该让应用起不来。
    return { ok: false, openAtLogin: false, changed: false, error: err instanceof Error ? err.message : String(err) };
  }
}
