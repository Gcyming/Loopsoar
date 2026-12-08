/**
 * 本轮产物：只显示主要的（用户要求），不是把所有产物都列出来。
 *
 * 策略边界：
 *   · 依赖/构建产物/日志/备份/临时文件不算产物；
 *   · 同一路径写多次只留最终状态（用户要看的是结果，不是过程）；
 *   · 按改动量排序，最多三个，其余计数。
 */
import { describe, expect, it } from "vitest";
import { collectPrimaryProducts, isProductPath, PRIMARY_PRODUCT_LIMIT } from "../../packages/mobile-ui/src/state/products.ts";

/** 造一条内嵌 diff 标记的工具结果（与 host artifacts.ts 同一协议）。 */
function toolStepWithDiff(path: string, oldText: string, newText: string, name = "file_write") {
  const payload = Buffer.from(JSON.stringify({ path, oldText, newText }), "utf8").toString("base64");
  return {
    kind: "tool" as const,
    id: "t-" + path,
    name,
    result: "已写入 " + path + "\n[__loops_diff__]" + payload + "[/__loops_diff__]",
    state: "done" as const,
  };
}

describe("路径筛选", () => {
  it("依赖与构建产物不算产物", () => {
    expect(isProductPath("node_modules/react/index.js")).toBe(false);
    expect(isProductPath("dist/mobile-runtime/cli.js")).toBe(false);
    expect(isProductPath(".loopsoar/skills/a/SKILL.md")).toBe(false);
    expect(isProductPath("build/app.log")).toBe(false);
  });

  it("源代码与文档算产物", () => {
    expect(isProductPath("src/main.ts")).toBe(true);
    expect(isProductPath("docs/说明.md")).toBe(true);
    expect(isProductPath("index.html")).toBe(true);
  });
});

describe("只显示主要的", () => {
  it("同一路径写多次只保留最后一次", () => {
    const timeline = [
      toolStepWithDiff("src/a.ts", "", "第一版"),
      toolStepWithDiff("src/a.ts", "第一版", "最终版"),
    ];
    const { items } = collectPrimaryProducts(timeline);
    expect(items).toHaveLength(1);
    expect(items[0]?.newText).toBe("最终版");
  });

  it("最多三个，其余计入 hidden", () => {
    const timeline = ["a", "b", "c", "d", "e"].map((name) =>
      toolStepWithDiff("src/" + name + ".ts", "", "line1\nline2\nline3"),
    );
    const result = collectPrimaryProducts(timeline);
    expect(result.items).toHaveLength(PRIMARY_PRODUCT_LIMIT);
    expect(result.hidden).toBe(2);
  });

  it("按改动量排序（改动大的在前）", () => {
    const big = Array.from({ length: 20 }, (_v, i) => "line" + i).join("\n");
    const timeline = [toolStepWithDiff("src/small.ts", "", "x"), toolStepWithDiff("src/big.ts", "", big)];
    const { items } = collectPrimaryProducts(timeline);
    expect(items[0]?.path).toBe("src/big.ts");
  });

  it("噪音路径被过滤掉，不占名额", () => {
    const timeline = [
      toolStepWithDiff("node_modules/x/index.js", "", "dep"),
      toolStepWithDiff("app.log", "", "log"),
      toolStepWithDiff("src/real.ts", "", "code"),
    ];
    const { items, hidden } = collectPrimaryProducts(timeline);
    expect(items.map((item) => item.path)).toEqual(["src/real.ts"]);
    expect(hidden).toBe(0);
  });

  it("没有 diff 标记的工具步骤不产生产物（正文提到文件名不算）", () => {
    const timeline = [
      { kind: "tool" as const, id: "t1", name: "file_list", result: "src/a.ts", state: "done" as const },
      { kind: "think" as const, text: "我要写 src/a.ts" },
    ];
    expect(collectPrimaryProducts(timeline).items).toHaveLength(0);
  });
});
