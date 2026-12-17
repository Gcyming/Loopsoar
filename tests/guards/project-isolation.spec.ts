/**
 * 守卫：项目环境隔离（Loopsoar ≠ slime / pilot project）。
 * 为什么用代码守卫：隔离靠人记不住——端口、路径、跨仓 import 任何一项串了都会在并行开发时静默互相污染。
 */
import { describe, expect, it } from "vitest";
import { readdirSync, readFileSync, statSync, existsSync } from "node:fs";
import path from "node:path";

const ROOT = process.cwd();
const SRC_DIRS = [
  "packages/core/src",
  "packages/services/src",
  "packages/shell/src",
  "packages/ui/src",
];

function walk(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    const p = path.join(dir, entry);
    if (statSync(p).isDirectory()) {
      if (entry === "node_modules" || entry === "dist") continue;
      walk(p, out);
    } else if (/\.(ts|tsx|mts|cts|cjs|mjs|js)$/.test(entry)) {
      out.push(p);
    }
  }
  return out;
}

function allSourceFiles(): string[] {
  const files: string[] = [];
  for (const d of SRC_DIRS) {
    const abs = path.join(ROOT, d);
    try {
      walk(abs, files);
    } catch {
      // 目录不存在（包尚未创建）时跳过
    }
  }
  return files;
}

describe("守卫：项目隔离（不与被测/旧项目串扰）", () => {
  it("源码不得跨仓库 import（pilot / slime 模块）", () => {
    const offenders: string[] = [];
    for (const f of allSourceFiles()) {
      const src = readFileSync(f, "utf8");
      const re = /(?:from\s+|require\(\s*)["'][^"']*(?:pilot|slime)[^"']*["']/i;
      if (re.test(src)) offenders.push(path.relative(ROOT, f));
    }
    expect(offenders, `发现跨项目 import：\n${offenders.join("\n")}`).toEqual([]);
  });

  it("源码不得出现旧仓库绝对路径（D:\\pilot project）", () => {
    const offenders: string[] = [];
    for (const f of allSourceFiles()) {
      const src = readFileSync(f, "utf8");
      if (/pilot[\s_-]?project/i.test(src)) offenders.push(path.relative(ROOT, f));
    }
    expect(offenders, `发现旧仓库路径引用：\n${offenders.join("\n")}`).toEqual([]);
  });

  /**
   * gateway 这个名字有两次决定，守卫要同时钉住两件事：
   *
   * ① 66cea93：`packages/gateway` 曾是「OpenAI 兼容的本地 Agent 代理」
   *    （把 headless Agent 暴露成 /v1/chat/completions），删除理由是「slime 遗留测试项，无实质作用」，
   *    并且**不留半接线**。所以那个实现**不许**以任何形式回来——下面第一条用例钉的是这件事
   *    （看内容，不看目录名）。
   * ② 2026-12-11（项目所有者决定）：这个名字改为指「设备配对 + 三档门禁 + 结构化 API」这一层。
   *    于是"包不存在"不再是判据，判据变成"这一层不许长出 OpenAI 兼容面 / 执行面 / 批准面"。
   *
   * 为什么判据从名字改成内容：按名字钉住的守卫会阻止一次正当的重命名，
   * 而真正要防的从来不是名字，是「slime 那个代理悄悄回来」。
   */
  it("gateway 的 OpenAI 兼容代理实现未被复活（按内容判，不按目录名判）", () => {
    const pkgDir = path.join(ROOT, "packages/gateway/src");
    if (existsSync(pkgDir)) {
      for (const file of readdirSync(pkgDir)) {
        const src = readFileSync(path.join(pkgDir, file), "utf8");
        // 判据是「注册成路由」而不是「提到过这个名字」：注释里讲历史必须允许，
        // 否则守卫会逼着以后所有人不敢写「为什么不做这件事」。
        expect(src, file + " 注册了 OpenAI 兼容端点").not.toContain('"/v1/chat/completions"');
        expect(src, file + " 注册了 OpenAI 兼容模型清单").not.toContain('"/v1/models"');
        expect(src, file + " 把 /v1 当路由前缀").not.toMatch(/path:\s*"\/v1\//);
      }
    }
    // 旧的半接线仍然不许回来。
    expect(existsSync(path.join(ROOT, "packages/shell/src/main/gatewayRuntime.ts"))).toBe(false);
    expect(existsSync(path.join(ROOT, "packages/shell/src/main/domains/gateway.ts"))).toBe(false);
  });

  /**
   * 「不留半接线」的正确判据不是文件名，而是**可达性**：
   * 一个运行时模块如果装配根没引用它，就是死代码——旧 gateway 正是这样被删的。
   */
  it("远程网关的运行时必须真的被装配根接上（不许留死代码）", () => {
    const idx = readFileSync(path.join(ROOT, "packages/shell/src/main/index.ts"), "utf8");
    expect(idx).toContain("installRemoteGateway");
    expect(existsSync(path.join(ROOT, "packages/shell/src/main/remoteGateway.ts"))).toBe(true);
    expect(existsSync(path.join(ROOT, "packages/shell/src/main/gatewayHost.ts"))).toBe(true);
    // 装配根里必须把真实的会话/内核/对话注入进去，而不是传空壳。
    expect(idx).toMatch(/installRemoteGateway\(\{[^}]*sessions[^}]*kernel[^}]*chat:/);
  });

  it("gateway 只做结构化 API：路由表里不得有批准/执行/PTY，且默认只听回环", () => {
    const policy = readFileSync(path.join(ROOT, "packages/gateway/src/policy.ts"), "utf8");
    // 这三个是「本机动作」：出现在远程侧路由表里等于把三档模式作废。
    for (const forbidden of ["/api/device/approve", "/api/device/force", "/api/device/unlock"]) {
      const registered = policy.split("GATEWAY_FORBIDDEN_PATHS")[0]?.includes('path: "' + forbidden + '"') ?? false;
      expect(registered, forbidden + " 不得登记为路由").toBe(false);
    }
    // 默认只监听回环：暴露到公网必须走隧道，不许把 0.0.0.0 当默认值。
    const server = readFileSync(path.join(ROOT, "packages/gateway/src/server.ts"), "utf8");
    expect(server).toContain('options.hostname ?? "127.0.0.1"');
  });

  it("embed 默认端口与 slime 隔离（8991，非 8999）", () => {
    const nodeSrc = readFileSync(path.join(ROOT, "packages/core/src/platform/node.ts"), "utf8");
    expect(nodeSrc).toContain("127.0.0.1:8991");
    expect(nodeSrc).not.toContain("127.0.0.1:8999");
  });

  it("shell 把 userData 显式落到品牌目录（%APPDATA%\\loopsoar）", () => {
    const idx = readFileSync(path.join(ROOT, "packages/shell/src/main/index.ts"), "utf8");
    // userData 落位抽到 bootWiring（入口行数天花板），入口必须调用该装配函数。
    expect(idx).toContain("configureUserData(app, APP_NAME");
    const boot = readFileSync(path.join(ROOT, "packages/shell/src/main/bootWiring.ts"), "utf8");
    expect(boot).toContain('setPath("userData"');
    // 目录归一化抽到无 Electron 依赖的 dataDir.ts（相对 LOOPSOAR_DATA_DIR 也能启动）
    expect(boot).toContain("resolveDataDir");
    const dataDir = readFileSync(path.join(ROOT, "packages/shell/src/main/dataDir.ts"), "utf8");
    expect(dataDir).toContain("DATA_DIR_NAME");
    expect(dataDir).toContain("path.resolve");
    expect(dataDir).toContain("appData");
  });

  it("品牌资产为仓库内自持的官方资产（shell/resources + ui/public）", () => {
    // 为什么断言存在 + 自持：旧项目串扰的直接表现就是「图标被换成了另一个项目的」，
    // 只允许品牌资产从本仓库的固定路径加载；且必须注明来源（README），资源缺失即红。
    const icon = path.join(ROOT, "packages/shell/resources/icon.png");
    const ico = path.join(ROOT, "packages/shell/resources/icon.ico");
    const logo = path.join(ROOT, "packages/ui/public/logo.png");
    const provenance = path.join(ROOT, "packages/shell/resources/README.md");
    expect(existsSync(icon), "缺少窗口图标（shell/resources/icon.png）").toBe(true);
    expect(existsSync(ico), "缺少多档图标（shell/resources/icon.ico）").toBe(true);
    expect(existsSync(logo), "缺少界面 logo（ui/public/logo.png）").toBe(true);
    expect(existsSync(provenance), "缺少品牌资产来源说明（shell/resources/README.md）").toBe(true);
    // 来源必须指向官方 app icon，且明确禁止旧项目图标
    const note = readFileSync(provenance, "utf8");
    expect(note).toContain("官方 app 图标");
    expect(note).toContain("app icon");
    expect(note).toContain("_old-slime-icons");
    for (const name of ["favicon.ico", "icon-32.png", "icon-192.png", "apple-touch-icon.png"]) {
      expect(existsSync(path.join(ROOT, "packages/ui/public", name)), `缺少界面图标（ui/public/${name}）`).toBe(true);
    }
  });

  it("UI/shell 不引用仓库外资产或旧项目资源路径", () => {
    const targets = [
      ...allSourceFiles().filter((f) => f.includes("packages/ui") || f.includes("packages/shell")),
      path.join(ROOT, "packages/ui/index.html"),
    ];
    const offenders: string[] = [];
    for (const f of targets) {
      const src = readFileSync(f, "utf8");
      // 只检查「真实引用」（src/href/url()），避免把注释里的叙述误伤：
      // ① 资源引用中出现旧项目名；② 出现仓库外绝对盘符路径。
      const assetRef = /(?:src|href)\s*=\s*["'][^"']*(?:slime|pilot)|url\(\s*["']?[^)]*(?:slime|pilot)/i;
      if (assetRef.test(src)) {
        offenders.push(`${path.relative(ROOT, f)}（引用旧项目资源）`);
      }
      if (/["'][A-Za-z]:[\\/]/.test(src)) {
        offenders.push(`${path.relative(ROOT, f)}（硬编码仓库外绝对路径）`);
      }
    }
    expect(offenders, `串扰风险：\n${offenders.join("\n")}`).toEqual([]);
  });
});
