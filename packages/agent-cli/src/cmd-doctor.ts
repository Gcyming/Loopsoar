/**
 * `doctor`：一次把「能不能跑」的全部前提摊开。
 *
 * 为什么值得单独做一个命令：CLI 的失败几乎都不是代码错，而是环境没配好
 * （数据目录指错、没有 provider、没有密钥、智能体 id 打错）。把这些一次性列清楚，
 * 比让用户对着一条「401」猜半天要好得多。输出刻意用 ✅/⚠️/❌ 三档，且给出修复命令。
 */
import fs from "node:fs";
import path from "node:path";
import { buildLlm, loadCliConfig, readWorkspaceRules } from "./config.js";
import { listAgents, resolveAgent } from "./agents.js";
import { createWriter, type OutputOptions } from "./output.js";

export interface DoctorOptions extends OutputOptions {
  agentId?: string;
  workspace?: string;
  dataDir?: string;
}

export function runDoctor(options: DoctorOptions): number {
  const writer = createWriter({ ...options, json: false });
  const config = loadCliConfig({ dataDir: options.dataDir, workspaceRoot: options.workspace });
  const rows: { level: "ok" | "warn" | "err"; label: string; detail: string }[] = [];

  // 1) 数据目录：不存在就是最常见的「为什么一个智能体都看不到」
  const dataExists = fs.existsSync(config.dataDir);
  rows.push({
    level: dataExists ? "ok" : "err",
    label: "数据目录",
    detail: dataExists
      ? config.dataDir
      : `${config.dataDir}（不存在：桌面端至少启动过一次，或用 --data-dir / LOOPSOAR_DATA_DIR 指定）`,
  });

  // 2) 模型服务
  if (config.provider) {
    rows.push({
      level: "ok",
      label: "模型服务",
      detail: `${config.provider.provider} · ${config.provider.model} · ${config.provider.baseUrl}`,
    });
  } else {
    rows.push({
      level: "err",
      label: "模型服务",
      detail: config.providersFileFound
        ? `${path.join(config.configDir, "providers.json")} 里没有可用条目（桌面「设置 · 供应商」里添加）`
        : `找不到 ${path.join(config.configDir, "providers.json")}（先在桌面端配一次，CLI 与桌面共用）`,
    });
  }

  // 3) 密钥（只报来源，不回传值）
  rows.push({
    level: config.apiKeySource ? "ok" : "err",
    label: "API Key",
    detail: config.apiKeySource
      ? `来自环境变量 ${config.apiKeySource}`
      : "缺少 LOOPSOAR_API_KEY（桌面端存在系统密钥库里的密钥，CLI 不解密，请用环境变量提供）",
  });

  // 4) 模型客户端能否构建（把「配置齐了但协议推错」也挡在这里）
  const built = buildLlm(config);
  rows.push({
    level: built.client ? "ok" : "err",
    label: "客户端",
    detail: built.client ? "可以发起请求" : built.reason ?? "无法构建",
  });

  // 5) 智能体
  const agents = listAgents(config);
  const resolved = resolveAgent(config, options.agentId);
  rows.push({
    level: resolved.agent ? "ok" : "err",
    label: "默认智能体",
    detail: resolved.agent
      ? `${resolved.agent.id}（${resolved.agent.name}）${resolved.agent.builtin ? " · 内置" : ""}`
      : resolved.error ?? "没有可用智能体",
  });
  if (agents.length > 0) {
    rows.push({
      level: "ok",
      label: "可用智能体",
      detail: agents.map((agent) => agent.id).join(" · "),
    });
  }

  // 6) 工作区与规则
  const workspaceExists = fs.existsSync(config.workspaceRoot);
  rows.push({
    level: workspaceExists ? "ok" : "warn",
    label: "工作区",
    detail: workspaceExists ? config.workspaceRoot : `${config.workspaceRoot}（不存在）`,
  });
  const rules = readWorkspaceRules(config.workspaceRoot);
  rows.push({
    level: rules.file ? "ok" : "warn",
    label: "规则文件",
    detail: rules.file ? `${rules.file}（${rules.text.length} 字符）` : "未找到 AGENTS.md / CLAUDE.md（不阻断，只是没有项目约束）",
  });

  // 7) 终端能力（CLI 的价值就在这：能改文件、能跑命令）
  rows.push({
    level: "ok",
    label: "运行时",
    detail: `Node ${process.version} · ${process.platform}/${process.arch}`,
  });

  const mark = { ok: writer.paint("ok", "✅"), warn: writer.paint("warn", "⚠️"), err: writer.paint("err", "❌") };
  process.stdout.write(`\n${writer.paint("bold", "Loopsoar CLI 自检")}\n\n`);
  for (const row of rows) {
    process.stdout.write(`${mark[row.level]} ${row.label.padEnd(12, " ")} ${row.detail}\n`);
  }
  const blocking = rows.filter((row) => row.level === "err");
  process.stdout.write("\n");
  if (blocking.length === 0) {
    process.stdout.write(`${writer.paint("ok", "可以开始：")}loopsoar-agent run \"你的任务\"\n`);
    return 0;
  }
  process.stdout.write(`${writer.paint("err", `还有 ${blocking.length} 项需要处理`)}（见上方 ❌）\n`);
  return 3;
}
