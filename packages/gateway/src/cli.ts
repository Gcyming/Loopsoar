/**
 * gateway 独立入口：让协议能在没有桌面窗口的情况下被 curl 验证。
 *
 * 存在的理由很具体：远程侧的客户端（手机 / 另一台电脑）不该为了联调去启动整个 Electron。
 * 它读的是**和桌面端同一个 dataDir**，所以：
 *   node dist/cli.js --data-dir "%APPDATA%\loopsoar"
 * 之后在桌面设置里配对、降档、批准，gateway 下一个请求就按新档位判定。
 *
 * 自检宿主（--self-test）只返回假会话：它验证的是协议与门禁，
 * 不是内核。要真会话就把 GatewayHost 换成桌面端的实现（下一步）。
 */
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createGatewayAccess } from "./fileStore.js";
import { createGateway, type GatewayHost } from "./server.js";
import { GATEWAY_DEFAULT_PORT, GATEWAY_FS_LIST_MAX_ENTRIES, GATEWAY_FS_MAX_BYTES } from "./protocol.js";

interface CliArgs {
  hostname: string;
  port: number;
  dataDir: string;
  selfTest: boolean;
  log: boolean;
}

function parseArgs(argv: readonly string[]): CliArgs {
  const args: CliArgs = {
    hostname: "127.0.0.1",
    port: GATEWAY_DEFAULT_PORT,
    dataDir: process.env.LOOPSOAR_DATA_DIR ?? path.join(os.homedir(), ".loopsoar"),
    selfTest: true,
    log: true,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    const next = (): string => {
      const value = argv[i + 1];
      if (value === undefined) throw new Error(arg + " 缺少取值");
      i += 1;
      return value;
    };
    if (arg === "--hostname") args.hostname = next();
    else if (arg === "--port") args.port = Number(next());
    else if (arg === "--data-dir") args.dataDir = next();
    else if (arg === "--self-test") args.selfTest = true;
    else if (arg === "--quiet") args.log = false;
    else if (arg === "--help" || arg === "-h") {
      console.log(
        [
          "用法: loopsoar-gateway [选项]",
          "",
          "  --hostname <host>   监听地址（默认 127.0.0.1；暴露到公网请走隧道，不要改成 0.0.0.0）",
          "  --port <port>       端口（默认 " + GATEWAY_DEFAULT_PORT + "，0 = 随机）",
          "  --data-dir <dir>    与桌面端共享的数据目录（读 device/ 下的档位与设备）",
          "  --self-test         使用自检宿主（默认；只验证协议与门禁）",
          "  --quiet             不打印访问日志",
        ].join("\n"),
      );
      process.exit(0);
    } else throw new Error("未知参数：" + arg);
  }
  if (!Number.isInteger(args.port) || args.port < 0 || args.port > 65535) throw new Error("端口不合法");
  return args;
}

/**
 * 自检宿主：一次会话、投影回显、对话返回固定 turnId。
 *
 * 只读面（listDir/readFile）**只开放自己的 --data-dir**：自检模式的意义是"验证协议与门禁"，
 * 不是"给一个能读整台机器的演示后端"。抓屏直接 501 —— 没有屏幕就不要假装有，
 * 假装的结果是客户端以为自己拿到了画面。
 */
function selfTestHost(dataDir: string): GatewayHost {
  const createdAt = Date.now();
  const root = path.resolve(dataDir);
  return {
    describe: () => ({ host: os.hostname(), platform: process.platform, version: "self-test" }),
    listSessions: async () => [
      { id: "self-test", title: "自检会话（gateway 协议验证）", updatedAt: createdAt, turns: 1, status: "idle" },
    ],
    viewSession: async (sessionId) =>
      sessionId === "self-test"
        ? { sessionId, status: "idle", finalText: "这是自检宿主的回显。", tools: [], lastSeq: 0, updatedAt: createdAt }
        : null,
    sendChat: async (sessionId, text) => (sessionId === "self-test" ? { turnId: "turn-" + text.length } : null),
    listDir: async (dirPath) => {
      const target = path.resolve(root, dirPath || ".");
      if (target !== root && !target.startsWith(root + path.sep)) {
        throw Object.assign(new Error("自检模式只能读 data-dir"), { statusCode: 403 });
      }
      const names = await fsp.readdir(target, { withFileTypes: true });
      const entries = [];
      for (const name of names.slice(0, GATEWAY_FS_LIST_MAX_ENTRIES)) {
        const info = await fsp.stat(path.join(target, name.name));
        entries.push({ name: name.name, kind: name.isDirectory() ? ("directory" as const) : ("file" as const), bytes: info.size, modifiedAt: info.mtimeMs });
      }
      return { path: target, entries, omitted: Math.max(0, names.length - entries.length) };
    },
    readFile: async (filePath) => {
      const target = path.resolve(root, filePath);
      if (target !== root && !target.startsWith(root + path.sep)) {
        throw Object.assign(new Error("自检模式只能读 data-dir"), { statusCode: 403 });
      }
      const info = await fsp.stat(target);
      if (info.size > GATEWAY_FS_MAX_BYTES) {
        throw Object.assign(new Error("文件超过 256KB"), { statusCode: 413 });
      }
      return { path: target, bytes: info.size, text: await fsp.readFile(target, "utf8"), truncated: false };
    },
    captureScreen: async () => {
      throw Object.assign(new Error("自检宿主没有屏幕：抓屏由桌面端提供"), { statusCode: 501 });
    },
    exec: async () => {
      // 自检模式不执行任何命令：它是"验证协议与门禁"的工具，不是一台远程 shell。
      throw Object.assign(new Error("自检宿主不执行命令：执行面由桌面端提供"), { statusCode: 501 });
    },
    timeline: async (sessionId) =>
      sessionId === "self-test"
        ? {
            sessionId,
            items: [
              { kind: "message" as const, role: "user" as const, text: "自检：你好", ts: createdAt },
              { kind: "message" as const, role: "assistant" as const, text: "自检：这是回显。", ts: createdAt + 1 },
            ],
            truncated: false,
          }
        : null,
    // 自检宿主没有待确认项：返回空列表是诚实的（不是"假装没有"）。
    approvals: async () => [],
    respondApproval: async () => false,
    asks: async () => [],
    respondAsk: async () => false,
    // 自检宿主没有真实供应商/工作区：返回空列表比编一份假的更诚实。
    models: async () => ({ providers: [], activeId: null, effort: null }),
    setActiveModel: async () => ({ ok: false, activeId: null, model: null }),
    workspaces: async () => ({ workspaces: [], activeId: null }),
  };
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  const access = createGatewayAccess(args.dataDir);
  const gateway = createGateway({
    host: selfTestHost(args.dataDir),
    access,
    hostname: args.hostname,
    port: args.port,
    log: args.log ? (line) => console.log(line) : undefined,
  });
  await gateway.listen();
  console.log("gateway 就绪: " + gateway.url);
  console.log("数据目录    : " + args.dataDir);
  console.log("当前档位    : " + access.mode.current());
  const pairing = gateway.localPairingCode();
  console.log(
    pairing
      ? "待用配对码  : " + pairing.code + "（" + new Date(pairing.expiresAt).toLocaleTimeString() + " 前有效）"
      : "待用配对码  : 无（请在桌面端设置 · 远程与设备里生成）",
  );
  const shutdown = () => {
    void gateway.close().then(() => process.exit(0));
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}

// CLI 只有被直接执行这一种用法（package.json 的 bin 指向它），不需要 import 守卫。
void main().catch((err: unknown) => {
  console.error("gateway 启动失败：" + (err instanceof Error ? err.message : String(err)));
  process.exit(1);
});
