#!/usr/bin/env node
/**
 * mobile-host 启动入口。
 *
 * 用法：
 *   pnpm --filter loopsoar-mobile-host start -- --port=8787
 *   tsx packages/mobile-host/src/cli.ts --data-dir=/sdcard/... --workspace=/sdcard/Loopsoar
 *
 * 模型配置有两种来源（都写进 <dataDir>/settings.json，之后以设置页为准）：
 *   · 启动参数：--llm-base / --llm-model / --llm-key / --llm-format（APK 原生壳用）
 *   · 环境变量：LOOPSOAR_LIVE_BASE_URL / LOOPSOAR_LIVE_MODEL / LOOPSOAR_LIVE_API_KEY
 * 两者都缺时不再 fail-fast 退出：宿主照常启动，用户在设置页里填——手机上多一个可用的
 * 设置页，比一个「进程起不来」的白屏更容易解释。缺少配置时 chat 会返回可读错误。
 */
import { createMobileHost, type MobileHostOptions } from "./server.js";
import { formatMobileHostBanner } from "./banner.js";

interface CliFlags {
  port?: number;
  host?: string;
  dataDir?: string;
  workspaceRoot?: string;
  staticDir?: string;
  pairingCode?: string;
  token?: string;
  permTimeoutMs?: number;
  llmBase?: string;
  llmModel?: string;
  llmKey?: string;
  llmFormat?: "auto" | "openai" | "anthropic";
  help: boolean;
}

const VALUE_FLAGS: Record<string, keyof Omit<CliFlags, "help">> = {
  "--port": "port",
  "-p": "port",
  "--host": "host",
  "--data-dir": "dataDir",
  "--workspace": "workspaceRoot",
  "--static-dir": "staticDir",
  "--pairing-code": "pairingCode",
  "--token": "token",
  "--perm-timeout-ms": "permTimeoutMs",
  "--llm-base": "llmBase",
  "--llm-model": "llmModel",
  "--llm-key": "llmKey",
  "--llm-format": "llmFormat",
};

export function parseCliArgs(argv: readonly string[]): CliFlags {
  const flags: CliFlags = { help: false };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]!;
    if (arg === "--help" || arg === "-h") {
      flags.help = true;
      continue;
    }
    const eq = arg.indexOf("=");
    const name = eq >= 0 ? arg.slice(0, eq) : arg;
    const key = VALUE_FLAGS[name];
    if (!key) continue;
    const value = eq >= 0 ? arg.slice(eq + 1) : argv[i + 1];
    if (value === undefined) continue;
    if (eq < 0) i += 1;
    if (key === "port" || key === "permTimeoutMs") {
      const parsed = Number(value);
      if (Number.isFinite(parsed) && parsed >= 0) flags[key] = Math.floor(parsed);
    } else if (key === "llmFormat") {
      if (value === "openai" || value === "anthropic" || value === "auto") flags.llmFormat = value;
    } else {
      flags[key] = value;
    }
  }
  return flags;
}

const USAGE = [
  "Loopsoar 移动端宿主",
  "",
  "参数：",
  "  --port=<port>              监听端口（默认 8787；0 = 随机）",
  "  --host=<addr>              监听地址（默认 0.0.0.0）",
  "  --data-dir=<dir>           数据目录（默认 ./.loopsoar/mobile-host）",
  "  --workspace=<dir>          Agent 工作区（默认当前目录）",
  "  --static-dir=<dir>         mobile-ui 构建产物目录（可选）",
  "  --pairing-code=<6位数字>   固定配对码（默认随机生成）",
  "  --token=<token>            固定访问令牌（原生壳自动配对用；跳过配对页）",
  "  --perm-timeout-ms=<ms>     审批超时（默认 300000，超时=拒绝）",
  "  --llm-base=<url>           模型端点（写入设置，缺省读环境变量）",
  "  --llm-model=<name>         模型名",
  "  --llm-key=<key>            API Key（只写进本机 settings.json，不打印）",
  "  --llm-format=auto|openai|anthropic",
  "",
  "环境变量：LOOPSOAR_LIVE_BASE_URL / LOOPSOAR_LIVE_MODEL / LOOPSOAR_LIVE_API_KEY",
].join("\n");

async function main(): Promise<void> {
  const flags = parseCliArgs(process.argv.slice(2));
  if (flags.help) {
    console.log(USAGE);
    return;
  }
  const options: MobileHostOptions = {
    env: process.env,
    ...(flags.port !== undefined ? { port: flags.port } : {}),
    ...(flags.host !== undefined ? { host: flags.host } : {}),
    ...(flags.dataDir !== undefined ? { dataDir: flags.dataDir } : {}),
    ...(flags.workspaceRoot !== undefined ? { workspaceRoot: flags.workspaceRoot } : {}),
    ...(flags.staticDir !== undefined ? { staticDir: flags.staticDir } : {}),
    ...(flags.pairingCode !== undefined ? { pairingCode: flags.pairingCode } : {}),
    ...(flags.token !== undefined ? { token: flags.token } : {}),
    ...(flags.permTimeoutMs !== undefined ? { permTimeoutMs: flags.permTimeoutMs } : {}),
    ...(flags.llmBase || flags.llmModel || flags.llmKey || flags.llmFormat
      ? {
          llmSeed: {
            ...(flags.llmBase ? { baseUrl: flags.llmBase } : {}),
            ...(flags.llmModel ? { model: flags.llmModel } : {}),
            ...(flags.llmKey ? { apiKey: flags.llmKey } : {}),
            ...(flags.llmFormat ? { format: flags.llmFormat } : {}),
          },
        }
      : {}),
  };
  let host;
  try {
    host = createMobileHost(options);
  } catch (err) {
    console.error("[mobile-host] 启动失败：" + (err instanceof Error ? err.message : String(err)));
    process.exitCode = 2;
    return;
  }
  try {
    const address = await host.listen();
    console.log(formatMobileHostBanner(host, address));
  } catch (err) {
    console.error("[mobile-host] 监听失败：" + (err instanceof Error ? err.message : String(err)));
    await host.close().catch(() => undefined);
    process.exitCode = 1;
    return;
  }
  let closing = false;
  const shutdown = (signal: string): void => {
    if (closing) return;
    closing = true;
    console.log("[mobile-host] 收到 " + signal + "，正在关闭…");
    void host
      .close()
      .then(() => {
        process.exitCode = 0;
      })
      .catch(() => {
        process.exitCode = 1;
      });
  };
  process.on("SIGINT", () => shutdown("SIGINT"));
  process.on("SIGTERM", () => shutdown("SIGTERM"));
}

const isEntry = (() => {
  const entry = process.argv[1] ?? "";
  return entry.endsWith("cli.ts") || entry.endsWith("cli.js");
})();

if (isEntry) void main();
