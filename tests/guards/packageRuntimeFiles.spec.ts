/**
 * 打包白名单必须覆盖「所有会被 spawn 的独立运行时」。
 *
 * 现场：0.0.3 首包漏了 lshBoot.mjs —— 界面能起来、终端一开就找不到引导脚本。
 * 这类缺漏单元测试抓不到（它只验源码逻辑，不验打包产物），所以在这里守一道。
 */
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = path.resolve(__dirname, "../..");
const read = (rel: string): string => fs.readFileSync(path.join(ROOT, rel), "utf8");

describe("打包产物完整性", () => {
  it("package.mjs 会暂存 lshBoot.mjs（否则安装包里没有终端运行时）", () => {
    const script = read("scripts/package.mjs");
    expect(script).toContain("lshBoot.mjs");
  });

  it("electron-builder 把 lshBoot.mjs 解包到 asar 外（子进程才能执行）", () => {
    const yml = read("electron-builder.yml");
    const block = yml.slice(yml.indexOf("asarUnpack:"));
    expect(block.slice(0, block.indexOf("extraResources"))).toContain("dist/lshBoot.mjs");
  });

  it("bundle-shell.mjs 会产出 lshBoot.mjs", () => {
    expect(read("scripts/bundle-shell.mjs")).toContain("lshBoot.mjs");
  });

  it("打包运行目录与 asar 解包表同时包含屏幕帧 Worker", () => {
    expect(read("scripts/package.mjs")).toContain('"frameWorker.mjs"');
    expect(read("electron-builder.yml")).toContain("dist/frameWorker.mjs");
  });

  it("Windows 安装包只携带正式屏幕助手与完整性清单", () => {
    const packageScript = read("scripts/package.mjs");
    const stageScript = read("scripts/stage-screen-agent.mjs");
    const yml = read("electron-builder.yml");
    expect(packageScript).toContain("stageScreenAgent");
    expect(yml).toContain("release/extra/tools/screen");
    expect(yml).toContain("to: tools/screen");
    expect(stageScript).toContain("windows_agent.cs");
    expect(stageScript).toContain("windows_agent_native.cs");
    expect(stageScript).toContain("windows_agent_targeting.cs");
    expect(stageScript).toContain("windows-agent.json");
    expect(stageScript).not.toContain("windows_fixture.cs");
    expect(stageScript).not.toContain("windows_fixture_control.cs");
  });
});
