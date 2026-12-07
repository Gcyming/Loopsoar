#!/usr/bin/env node
/**
 * 移动端产物构建：宿主单文件 bundle + Web UI。
 *
 * 为什么打单文件：APK 里只有一个 bionic Node，没有 node_modules；
 * mobile-host 的 ESM 依赖（core/services/mobile-terminal/ws/zod）必须由 esbuild 内联。
 * 输出与 APK 原生壳约定一致：
 *   runtime/cli.js            宿主 bundle（CJS，boot.js 用 require 加载）
 *   runtime/demo-upstream.js  演示用假 OpenAI 上游（CJS）
 *   runtime/web/              mobile-ui 构建产物（同源静态服务）
 *
 * 用法：
 *   node scripts/build-mobile.mjs [--out <dir>] [--skip-ui] [--skip-host] [--skip-deps]
 */
import { execSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const args = process.argv.slice(2);
const argOf = (name, fallback) => {
  const index = args.indexOf(name);
  return index >= 0 && args[index + 1] ? args[index + 1] : fallback;
};
const outDir = path.resolve(root, argOf("--out", "dist/mobile-runtime"));
const skipUi = args.includes("--skip-ui");
const skipHost = args.includes("--skip-host");
const skipDeps = args.includes("--skip-deps");

/** 所有子进程都走 shell：Windows 上 pnpm/npx 是 .cmd，execFile 无法直接执行。 */
function run(command) {
  console.log("$ " + command);
  execSync(command, { cwd: root, stdio: "inherit", shell: true });
}

// 1) 依赖包先编译：esbuild 只认已存在的 dist（workspace 包 exports 指向 dist）
if (!skipDeps) {
  run(
    "pnpm --filter loopsoar-contracts --filter loopsoar-core --filter loopsoar-services " +
      "--filter loopsoar-mobile-terminal --filter loopsoar-mobile-host build",
  );
}

fs.mkdirSync(outDir, { recursive: true });
// 关键：本仓库根 package.json 是 "type": "module"，产物目录若继承它，cli.js 会被当 ESM 解析
// （bundle 是 CJS，boot.js 用 require 加载）。这里显式声明 commonjs，避免「SyntaxError: Invalid token」。
fs.writeFileSync(path.join(outDir, "package.json"), JSON.stringify({ type: "commonjs" }, null, 2) + "\n", "utf8");

// 2) 宿主：单文件 CJS bundle
if (!skipHost) {
  run(
    "npx esbuild packages/mobile-host/src/cli.ts --bundle --platform=node --target=node20 --format=cjs " +
      // 不要加 --banner shebang：源文件 cli.ts 第一行已有 #!，esbuild 会原样保留；
      // 再加一次会得到两行 shebang，第二行不是模块首行、Node 不会剥离 → SyntaxError。
      '"--outfile=' + path.join(outDir, "cli.js") + '" --log-level=warning',
  );
  const size = fs.statSync(path.join(outDir, "cli.js")).size;
  console.log("宿主 bundle: " + path.join(outDir, "cli.js") + " (" + Math.round(size / 1024) + " KB)");
}

// 3) Web UI：vite 产物直接落到 runtime/web
if (!skipUi) {
  run('pnpm --filter loopsoar-mobile-ui exec vite build --outDir "' + path.join(outDir, "web") + '" --emptyOutDir');
  console.log("Web UI: " + path.join(outDir, "web"));
}

// 4) 演示上游（CJS，APK 演示模式用）
const demoSource = path.join(root, "scripts", "demo-upstream.mjs");
if (fs.existsSync(demoSource)) {
  run(
    'npx esbuild scripts/demo-upstream.mjs --bundle --platform=node --target=node20 --format=cjs ' +
      '"--outfile=' + path.join(outDir, "demo-upstream.js") + '" --log-level=warning',
  );
}

// 5) 扩展 worker：与桌面**同一个文件**（协议在 core/extensionWorker.ts 里唯一）。
//    手机上扩展同样跑在独立子进程里：crash/死循环不会拖垮宿主。
const workerSource = path.join(root, "packages", "shell", "src", "main", "extensionWorker.mjs");
if (fs.existsSync(workerSource)) {
  fs.copyFileSync(workerSource, path.join(outDir, "extensionWorker.mjs"));
  console.log("扩展 worker: " + path.join(outDir, "extensionWorker.mjs"));
}

console.log("完成：" + outDir);
