/**
 * 自定义标题栏的窗口控制（从 main/index.ts 拆出）。
 *
 * 为什么单独成模块：
 *   · 「关闭」这一条包含托盘策略分支与强制销毁兜底，是本项目最容易被改坏的一段
 *     （历史上出过「点了关闭没反应」和「点关闭直接退出」两类故障），单独成文件才好在测试里钉住；
 *   · 组合根有行数天花板守卫（只降不升），窗口控制与会话/浏览器栈没有共享状态。
 */
import type { WindowControls } from "./domains/window.js";

/** 主窗口的最小结构面（真实 BrowserWindow 满足；测试用假对象）。 */
export interface ControlledWindow {
  minimize(): void;
  maximize(): void;
  unmaximize(): void;
  isMaximized(): boolean;
  isFocused(): boolean;
  isDestroyed(): boolean;
  close(): void;
  destroy(): void;
}

export interface WindowControlsDeps {
  getWindow: () => ControlledWindow | null;
  /** 读取「关闭窗口」策略；缺省按托盘处理（关窗不能因为读配置失败就杀掉应用）。 */
  getCloseBehavior: () => "tray" | "quit";
  /** 关闭未生效时的兜底时机（默认 800ms；测试可缩短）。 */
  forceCloseAfterMs?: number;
  onWarn?: (message: string, detail?: unknown) => void;
}

/**
 * 关闭策略：任何异常都按托盘处理（关窗绝不能因为读配置失败就杀掉应用）。
 * 纯函数 + 注入读配置，方便单测钉住「配置读崩了也不退出」。
 */
export function resolveCloseBehavior(readConfigured: () => "tray" | "quit" | undefined): "tray" | "quit" {
  try {
    return readConfigured() ?? "tray";
  } catch {
    return "tray";
  }
}

export function createWindowControls(deps: WindowControlsDeps): WindowControls {
  const warn = deps.onWarn ?? ((message, detail) => console.warn(message, detail));
  return {
    minimize: () => deps.getWindow()?.minimize(),
    toggleMaximize: () => {
      const win = deps.getWindow();
      if (!win || win.isDestroyed()) return;
      if (win.isMaximized()) win.unmaximize();
      else win.maximize();
    },
    close: () => {
      const win = deps.getWindow();
      if (!win || win.isDestroyed()) return;
      // 「关闭 = 最小化到托盘」时，close 事件会被托盘策略拦截成 hide，窗口既不销毁也不退出。
      // 这里若继续走下面的强制销毁兜底，800ms 后窗口就会被干掉 —— 托盘常驻瞬间退化成退出，
      // 用户看到的就是「一点关闭就没了」。托盘模式下必须提前返回。
      const trayMode = deps.getCloseBehavior() === "tray";
      try {
        win.close();
      } catch (err) {
        warn("[Loopsoar] 关闭主窗口失败，改为强制销毁：", err instanceof Error ? err.message : err);
        win.destroy();
        return;
      }
      if (trayMode) return;
      // 兜底：若某次 close 被渲染层卸载钩子/浮层窗口拖住而未真正销毁，到点强制销毁，
      // 保证右上角退出键不会「点了没反应」（用户 m05586 反馈的老问题）。
      setTimeout(() => {
        if (!win.isDestroyed()) {
          warn("[Loopsoar] 主窗口关闭未生效，强制销毁");
          win.destroy();
        }
      }, deps.forceCloseAfterMs ?? 800).unref?.();
    },
    isMaximized: () => deps.getWindow()?.isMaximized() ?? false,
    isFocused: () => deps.getWindow()?.isFocused() ?? false,
  };
}
