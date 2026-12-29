import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { filterRemoteMcpForLocalTask } from "../../packages/shell/src/main/mcpRouting.ts";

const registryTools = [
  {
    name: "screen_operate",
    description: "本机屏幕操作唯一入口",
  },
  {
    name: "mcp__remote_connection__remote_status",
    description: "查看远程设备状态",
  },
  {
    name: "mcp__remote_connection__remote_exec",
    description: "在远程设备上执行命令",
  },
  {
    name: "mcp__github__search",
    description: "Search GitHub issues",
  },
  {
    name: "terminal_run",
    description: "Run a local command",
  },
];

describe("MCP 与本地屏幕操作的调度隔离", () => {
  it("普通本地任务隐藏 Remote Connection MCP 工具，避免替代 screen_operate", () => {
    const names = filterRemoteMcpForLocalTask({
      names: registryTools.map((tool) => tool.name),
      tools: registryTools,
      userText: "帮我在记事本里修改标题并保存",
    });
    expect(names).toContain("screen_operate");
    expect(names).toContain("mcp__github__search");
    expect(names).not.toContain("mcp__remote_connection__remote_status");
    expect(names).not.toContain("mcp__remote_connection__remote_exec");
  });

  it("用户明确提到远程连接、手机、Cloudflare、MCP 或 remote 工具时保留这些工具", () => {
    for (const userText of [
      "用远程连接查看手机状态",
      "调用 remote_status 检查 Remote Connection",
      "帮我测试 Cloudflare 移动端远程控制",
      "用 MCP 里的 remote_exec 跑一下",
    ]) {
      const names = filterRemoteMcpForLocalTask({
        names: registryTools.map((tool) => tool.name),
        tools: registryTools,
        userText,
      });
      expect(names).toContain("mcp__remote_connection__remote_status");
      expect(names).toContain("mcp__remote_connection__remote_exec");
    }
  });

  it("没有内置 screen_operate 时保持原工具面，不破坏旧壳层或其他远程 MCP 使用", () => {
    const tools = registryTools.filter((tool) => tool.name !== "screen_operate");
    expect(filterRemoteMcpForLocalTask({
      names: tools.map((tool) => tool.name),
      tools,
      userText: "查看窗口",
    })).toContain("mcp__remote_connection__remote_status");
  });

  it("工具名不明显但描述声明是远程设备/云连接时，也会按远程替代工具处理", () => {
    const tools = [
      { name: "screen_operate", description: "本机屏幕" },
      { name: "mcp__phone_bridge__status", description: "查看远程设备状态" },
      { name: "mcp__phone_bridge__exec", description: "remote device command" },
    ];
    const names = filterRemoteMcpForLocalTask({
      names: tools.map((tool) => tool.name),
      tools,
      userText: "操作 Windows 计算器",
    });
    expect(names).toEqual(["screen_operate"]);
  });

  it("主进程工具面解析接入过滤逻辑", () => {
    const index = fs.readFileSync(
      path.resolve(__dirname, "../../packages/shell/src/main/index.ts"),
      "utf8",
    );
    expect(index).toContain("filterRemoteMcpForLocalTask");
  });
});
