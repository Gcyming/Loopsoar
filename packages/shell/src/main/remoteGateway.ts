/**
 * remote gateway 的生命周期：跟着偏好开关走，进程内起停。
 *
 * 三个设计取舍：
 *
 * ① **进程内**而不是子进程：gateway 需要本机的 ChatService / 内核 / 会话存储，
 *    跨进程就得再造一条 IPC 桥——那正是"半接线"的来源（旧 gateway 就是这么被删的）。
 * ② **共享同一个 device 状态实例**：用 shell 的 getDeviceAccess 传进去，
 *    而不是让 gateway 自己再读一遍文件。否则同一进程里会有两份档位缓存，
 *    桌面设置页批准的档位与网关判定的档位可能短暂不一致。
 * ③ **配置变更靠 mtime 轮询**：设置页保存偏好没有可靠的"已生效"事件，
 *    而 device 状态本来就靠 mtime 热重载。2 秒轮询一次小文件，成本可忽略，
 *    并且顺带支持「直接改 preferences.json」这种调试路径（本仓库一贯支持）。
 */
import fs from "node:fs";
import path from "node:path";
import { createGateway, type Gateway } from "loopsoar-gateway";
import { getDeviceAccess } from "./deviceAccess.js";
import { createShellGatewayHost, type ShellGatewayHostDeps } from "./gatewayHost.js";

export interface RemoteGatewayDeps extends Omit<ShellGatewayHostDeps, "log"> {
  dataDir: string;
  /** 偏好目录（读 preferences.json 的 mtime 判断是否需要重新应用）。 */
  configDir: string;
  /**
   * 读偏好（可以是整份 Preferences）。
   * 收 unknown 而不是窄类型：偏好来自磁盘 JSON，边界上做一次字段收敛，
   * 比让装配根去拼一个形状更不容易漂（契约加字段时这里不用改）。
   */
  prefs: () => unknown;
  log?: (line: string) => void;
  /** 轮询间隔（测试可关掉）。 */
  pollMs?: number;
  /**
   * 把 launchAtLogin 偏好落到操作系统启动项（注入 app.setLoginItemSettings）。
   * 放在这里而不是另起一套轮询：配置变更本来就走 preferences.json 的 mtime。
   */
  applyLaunchAtLogin?: (enabled: boolean) => void;
}

export interface RemoteGatewayStatus {
  enabled: boolean;
  running: boolean;
  url: string | null;
  port: number | null;
  lastError: string | null;
  /** 执行面总开关（与档位独立，默认关）。 */
  execEnabled: boolean;
}

export interface RemoteGateway {
  /** 读一次偏好并让运行态与之对齐（幂等）。 */
  apply(): Promise<void>;
  status(): RemoteGatewayStatus;
  stop(): Promise<void>;
  /** 装到装配根：立即应用一次 + 开始轮询；返回卸载函数。 */
  install(): () => void;
}

const DEFAULT_POLL_MS = 2_000;

/**
 * 进程级引用：让设置页（device:status）能看到网关是否在跑、监听在哪。
 * 只存一个引用，不缓存状态——状态一律问它本人，避免出现第二份真相。
 */
let installed: RemoteGateway | null = null;

/** 装配根只写一行：建实例 + 应用一次 + 开始轮询，返回卸载函数。 */
export function installRemoteGateway(deps: RemoteGatewayDeps): () => void {
  installed = createRemoteGateway(deps);
  return installed.install();
}

/** 给 IPC 用的实时状态；未装配（测试/无桌面）时返回 null，让 UI 显示"未启用"。 */
export function remoteGatewayStatus(): RemoteGatewayStatus | null {
  return installed?.status() ?? null;
}

/** 从任意偏好对象里取出网关关心的两项（非法值当未设置）。 */
export function readGatewayPrefs(raw: unknown): { enabled: boolean; port: number; execEnabled: boolean; launchAtLogin: boolean } {
  const source = typeof raw === "object" && raw !== null ? (raw as Record<string, unknown>) : {};
  const port = typeof source.gatewayPort === "number" && Number.isInteger(source.gatewayPort) && source.gatewayPort >= 1024 && source.gatewayPort <= 65535
    ? source.gatewayPort
    : 8471;
  return {
    enabled: source.gatewayEnabled === true,
    port,
    // 执行面独立开关：默认关。能看见 ≠ 能动手。
    execEnabled: source.gatewayExecEnabled === true,
    // 开机自启同样默认关（侵入性动作不替用户决定）。
    launchAtLogin: source.launchAtLogin === true,
  };
}

export function createRemoteGateway(deps: RemoteGatewayDeps): RemoteGateway {
  const log = deps.log ?? (() => {});
  let server: Gateway | null = null;
  let runningPort: number | null = null;
  let lastError: string | null = null;
  let applying: Promise<void> = Promise.resolve();
  /** 上一次已应用的自启状态：避免每次轮询都去写注册表。 */
  let lastLaunchAtLogin: boolean | null = null;

  function status(): RemoteGatewayStatus {
    const prefs = readGatewayPrefs(deps.prefs());
    return {
      enabled: prefs.enabled,
      running: server !== null,
      url: server?.url ?? null,
      port: runningPort,
      lastError,
      execEnabled: prefs.execEnabled,
    };
  }

  async function stopServer(): Promise<void> {
    if (!server) return;
    const current = server;
    server = null;
    runningPort = null;
    await current.close();
    log("[gateway] 已停止");
  }

  async function apply(): Promise<void> {
    const prefs = readGatewayPrefs(deps.prefs());

    // 自启与网关开关无关：即使远程网关关着，开机自启也该按偏好生效。
    if (prefs.launchAtLogin !== lastLaunchAtLogin) {
      lastLaunchAtLogin = prefs.launchAtLogin;
      deps.applyLaunchAtLogin?.(prefs.launchAtLogin);
    }

    const want = prefs.enabled;
    const port = prefs.port;

    if (!want) {
      await stopServer();
      return;
    }
    // 端口变了就重起（换端口没有热改的办法，node 的 server 不支持）。
    if (server && runningPort === port) return;
    await stopServer();

    const host = createShellGatewayHost({ ...deps, ...(deps.log ? { log: deps.log } : {}) });
    const next = createGateway({
      host,
      access: getDeviceAccess(deps.dataDir),
      // 只监听回环：对公网暴露必须由隧道完成（Access + Service Token 在隧道侧）。
      port,
      /**
       * 采信 CF/X-Forwarded-For。
       * 为什么在这里开、而不是在网关里默认开：网关是原语，默认必须安全（默认不采信）。
       * 而这一层永远绑 127.0.0.1 —— 能连上它的只有本机进程和 cloudflared，
       * 此时 CF-Connecting-IP 是**唯一**有意义的来源信号；不采信的话，
       * 本机批准弹窗里的"来源"永远是 127.0.0.1，等于没有信息。
       */
      trustProxy: true,
      // 执行面总开关：与档位是两个独立闸，默认关。
      execEnabled: readGatewayPrefs(deps.prefs()).execEnabled,
      log: (line) => log(line),
    });
    try {
      await next.listen();
      server = next;
      runningPort = next.port;
      lastError = null;
      log("[gateway] 已在 " + next.url + " 监听（档位：" + String(getDeviceAccess(deps.dataDir).mode.current()) + "）");
    } catch (err) {
      lastError = err instanceof Error ? err.message : String(err);
      log("[gateway] 启动失败：" + lastError);
      await next.close().catch(() => {});
    }
  }

  return {
    status,
    stop: stopServer,
    apply() {
      // 串行化：轮询与设置保存可能同时触发，避免起两个监听。
      applying = applying.then(apply, apply);
      return applying;
    },
    install() {
      void this.apply();
      const pollMs = deps.pollMs ?? DEFAULT_POLL_MS;
      if (pollMs <= 0) return () => {};
      const file = path.join(deps.configDir, "preferences.json");
      let mtime = 0;
      try {
        mtime = fs.statSync(file).mtimeMs;
      } catch {
        mtime = 0;
      }
      const timer = setInterval(() => {
        let next = 0;
        try {
          next = fs.statSync(file).mtimeMs;
        } catch {
          next = 0;
        }
        if (next === mtime) return;
        mtime = next;
        void this.apply();
      }, pollMs);
      // unref：偏好没变时不要因为这条定时器把进程钉住（退出流程照旧由 quitGuard 管）。
      timer.unref?.();
      return () => clearInterval(timer);
    },
  };
}
