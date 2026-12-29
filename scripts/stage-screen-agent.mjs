/**
 * 构建阶段编出正式 Windows 屏幕助手。
 * 只打包生产源码，不把测试夹具或测试控制器带进安装包。
 */
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SOURCE_DIR = path.join(ROOT, "packages", "shell", "tools", "screen");
export const SCREEN_AGENT_SOURCES = [
  "windows_agent_native.cs",
  "windows_agent_targeting.cs",
  "windows_agent.cs",
];
export const SCREEN_AGENT_PROTOCOL_VERSION = 1;

function compilerCandidates() {
  const windir = process.env.WINDIR ?? "C:\\Windows";
  return [
    path.join(windir, "Microsoft.NET", "Framework64", "v4.0.30319", "csc.exe"),
    path.join(windir, "Microsoft.NET", "Framework", "v4.0.30319", "csc.exe"),
  ];
}

export function stageScreenAgent(root = ROOT) {
  if (process.platform !== "win32") return null;
  const csc = compilerCandidates().find((candidate) => existsSync(candidate));
  if (!csc) throw new Error("SCREEN_AGENT_COMPILER_MISSING");
  const outDir = path.join(root, "release", "extra", "tools", "screen");
  rmSync(outDir, { recursive: true, force: true });
  mkdirSync(outDir, { recursive: true });
  const output = path.join(outDir, "windows-agent.exe");
  const fw = path.dirname(csc);
  execFileSync(csc, [
    "/nologo",
    "/target:exe",
    "/optimize+",
    `/out:${output}`,
    `/r:${path.join(fw, "System.Web.Extensions.dll")}`,
    `/r:${path.join(fw, "System.Drawing.dll")}`,
    `/r:${path.join(fw, "WPF", "UIAutomationClient.dll")}`,
    `/r:${path.join(fw, "WPF", "UIAutomationTypes.dll")}`,
    `/r:${path.join(fw, "WPF", "WindowsBase.dll")}`,
    ...SCREEN_AGENT_SOURCES.map((file) => path.join(SOURCE_DIR, file)),
  ], { windowsHide: true, stdio: "pipe", timeout: 30_000 });
  const sha256 = createHash("sha256").update(readFileSync(output)).digest("hex");
  writeFileSync(
    path.join(outDir, "windows-agent.json"),
    `${JSON.stringify({
      version: SCREEN_AGENT_PROTOCOL_VERSION,
      sha256,
      sources: SCREEN_AGENT_SOURCES,
    }, null, 2)}\n`,
    "utf8",
  );
  return { output, sha256, version: SCREEN_AGENT_PROTOCOL_VERSION };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const staged = stageScreenAgent();
  if (staged) console.log(`Windows 屏幕助手已暂存：${staged.output}`);
}
