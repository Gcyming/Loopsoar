/**
 * 开机自启：把一个偏好变成操作系统级的启动项。
 *
 * 为什么单独一个文件、且只接受注入的 `app`：
 *   · 它改的是**操作系统**的启动项，不该藏在某个大装配文件里顺手做；
 *   · 需要可单测（假 app 断言调用参数），也需要"失败不打断启动"的语义；
 *   · `openAsHidden` 是关键：开机时直接进托盘，不弹主窗口——否则每次开机都被一个窗口糊脸。
 *
 * 为什么不只看 `openAtLogin`（Electron 45 实测）：
 *   · 开发态/带 args 的条目，即使注册表里明明有那一条，`getLoginItemSettings(probe).openAtLogin`
 *     也可能返回 false（Electron 会把 `--no-sandbox` 之类的开关从读回的 args 里吞掉，
 *     并且条目名/应用身份的匹配会让布尔值失真）；
 *   · 打包态的 `launchItems` 只按「当前 execPath」过滤，看不到开机项里指向旧
 *     dev electron.exe 的残留值。若因此早退，用户关掉自启后旧条目会永远留在 Run 里。
 *   · 所以：开启看 `launchItems` 里是否有 name/path/args 都对的启用条目；
 *     关闭时只要给了稳定 `name`，就按 name 明确删一次（name-only 删除不依赖 path/args）。
 */
/** Electron 的 setLoginItemSettings 参数子集（只列我们用到的）。 */
export interface LoginItemSettings {
  openAtLogin: boolean;
  openAsHidden?: boolean;
  /** 可执行文件路径：**开发态必须显式给**，否则注册的是裸 electron.exe。 */
  path?: string;
  args?: string[];
  /**
   * 启动项名称（Windows 即 HKCU\...\Run 的值名）。必须传一个跨版本稳定的名字：
   * 删除时 Electron 靠它定位条目，不依赖 path/args 是否一致；不传则回落到
   * Electron 默认的 AppUserModelId，dev 与打包态可能各写各的、旧值删不掉。
   */
  name?: string;
  /** Windows：true = 启用（清掉 StartupApproved 的禁用标记）；省略不改。 */
  enabled?: boolean;
}

/** launchItems 里的单条启动项（Electron 45 起 getLoginItemSettings 会返回）。 */
export interface LoginItemLaunchItem {
  name?: string;
  path?: string;
  args?: string[];
  enabled?: boolean;
}

export interface LoginItemApp {
  setLoginItemSettings(settings: LoginItemSettings): void;
  /**
   * 查询启动项，同时看布尔值和具体条目：
   *   · `openAtLogin` 在 Electron 45 下对带 args 的条目经常为 false，只能作旧版兼容兜底；
   *   · `launchItems` 才是真实存在的条目列表（按 path 过滤）。老 fake/旧 Electron 可能不返回它。
   */
  getLoginItemSettings(options?: { path?: string; args?: string[] }): {
    openAtLogin: boolean;
    launchItems?: LoginItemLaunchItem[];
    executableWillLaunchAtLogin?: boolean;
  };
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
  /** 稳定启动项名；传了以后开启/关闭都以这个名字为准。 */
  name?: string;
}

export interface LoginItemResult {
  ok: boolean;
  /** 应用后的真实状态（以系统读回为准，不相信自己的入参）。 */
  openAtLogin: boolean;
  changed: boolean;
  error?: string;
}

function normalizePath(p: string): string {
  return p.replace(/^"+|"+$/g, "").replace(/\//g, "\\").toLowerCase();
}

/**
 * Electron 读回的 launchItems.args 会滤掉 `--no-sandbox` 这类开关（实测 Electron 45），
 * 而注册表里的原始值带着它。比较“是不是同一条”时只比非开关参数（入口路径等）。
 */
function comparableArgs(args: string[] | undefined): string[] {
  return (args ?? []).filter((a) => !a.startsWith("-"));
}

function sameArgs(a: string[] | undefined, b: string[] | undefined): boolean {
  const x = comparableArgs(a);
  const y = comparableArgs(b);
  return x.length === y.length && x.every((v, i) => v === y[i]);
}

export function applyLaunchAtLogin(app: LoginItemApp, enabled: boolean, options: LoginItemOptions = {}): LoginItemResult {
  try {
    // 按具体条目探测：args 变了就是「这一条还没注册」，而不是「已经开着」。
    const probe = options.path ? { path: options.path, ...(options.args ? { args: options.args } : {}) } : undefined;
    const beforeState = app.getLoginItemSettings(probe);
    const beforeItems = Array.isArray(beforeState.launchItems) ? beforeState.launchItems : null;

    const isCurrent = (item: LoginItemLaunchItem): boolean =>
      item.enabled !== false &&
      (!options.name || item.name === options.name) &&
      (!options.path || (item.path !== undefined && normalizePath(item.path) === normalizePath(options.path))) &&
      sameArgs(item.args, options.args);

    type LoginItemState = ReturnType<LoginItemApp["getLoginItemSettings"]>;
    // 语义上的「当前启用了我们这一条」：
    //   · 有 launchItems 就逐条核对（Electron 45 的真实路径，不信任失真的 openAtLogin）；
    //   · 没有 launchItems（旧 fake / 旧 Electron）退回 openAtLogin。
    const isActive = (state: LoginItemState): boolean => {
      const items = Array.isArray(state.launchItems) ? state.launchItems : null;
      if (!items) return state.openAtLogin === true;
      return items.some(isCurrent);
    };

    const beforeActive = isActive(beforeState);
    if (enabled) {
      if (beforeActive) return { ok: true, openAtLogin: true, changed: false };
      // 同名旧条目可能指向旧的 dev electron.exe（换打包版/换入口后）：写同名值会直接覆盖它。
      // 传 enabled:true 顺便清掉 StartupApproved 里的禁用标记（曾关过但 Run 值仍在的情况）。
      app.setLoginItemSettings({
        openAtLogin: true,
        openAsHidden: true,
        ...(options.name ? { name: options.name, enabled: true } : {}),
        ...(options.path ? { path: options.path } : {}),
        ...(options.args && options.args.length > 0 ? { args: options.args } : {}),
      });
      const afterState = app.getLoginItemSettings(probe);
      const afterActive = isActive(afterState);
      return { ok: true, openAtLogin: afterActive, changed: beforeActive !== afterActive };
    }

    // 没有稳定 name 的旧调用：只在探测到确实开着时才去删，避免每轮无意义写注册表。
    if (!options.name && !beforeActive) return { ok: true, openAtLogin: false, changed: false };
    // 给了 name：即使 probe 说“没开”也按名字删一次。
    //   - Electron 45 带 args 的探测可能假阴性；
    //   - 打包态看不到指向旧 electron.exe 的残留值（launchItems 按当前 execPath 过滤）。
    // name-only 删除已被实测证明能清掉 path/args 不同的同名旧值。
    app.setLoginItemSettings({
      openAtLogin: false,
      openAsHidden: false,
      ...(options.name ? { name: options.name } : {}),
      ...(!options.name && options.path ? { path: options.path } : {}),
      ...(!options.name && options.args && options.args.length > 0 ? { args: options.args } : {}),
    });
    const afterState = app.getLoginItemSettings(probe);
    const afterActive = isActive(afterState);
    return { ok: true, openAtLogin: afterActive, changed: beforeActive !== afterActive };
  } catch (err) {
    // 自启是旁路能力：注册表被策略锁死 / 开发态没有安装包，都不该让应用起不来。
    return { ok: false, openAtLogin: false, changed: false, error: err instanceof Error ? err.message : String(err) };
  }
}
