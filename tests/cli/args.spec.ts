/**
 * CLI 参数解析：拼错选项必须报错，不能把 --jsno 当成任务文本。
 */
import { describe, expect, it } from "vitest";
import { ArgsError, flagBool, flagNumber, flagString, parseArgs } from "../../packages/agent-cli/src/args.ts";

describe("CLI 参数解析", () => {
  it("子命令与位置参数", () => {
    const parsed = parseArgs(["run", "审查", "这个仓库"]);
    expect(parsed.command).toBe("run");
    expect(parsed.positionals).toEqual(["审查", "这个仓库"]);
  });

  it("长选项支持空格与等号两种写法", () => {
    expect(parseArgs(["run", "--agent", "rev", "x"]).flags.agent).toBe("rev");
    expect(parseArgs(["run", "--agent=rev", "x"]).flags.agent).toBe("rev");
  });

  it("布尔开关与短选项", () => {
    const parsed = parseArgs(["run", "--json", "-q", "x"]);
    expect(flagBool(parsed.flags, "json")).toBe(true);
    expect(flagBool(parsed.flags, "quiet")).toBe(true);
  });

  it("-- 之后一律当位置参数（任务文本里可以有 --）", () => {
    const parsed = parseArgs(["run", "--", "--不是选项"]);
    expect(parsed.positionals).toEqual(["--不是选项"]);
  });

  it("未知选项报错（拼错必须立刻可见）", () => {
    expect(() => parseArgs(["run", "--jsno"])).toThrow(ArgsError);
  });

  it("取值选项后面跟了另一个选项 = 缺值，而不是把选项当值", () => {
    expect(() => parseArgs(["run", "--agent", "--json"])).toThrow(/需要一个值/);
  });

  it("数字选项非法值报错", () => {
    const parsed = parseArgs(["run", "--max-rounds", "abc"]);
    expect(() => flagNumber(parsed.flags, "max-rounds")).toThrow(/需要数字/);
    expect(flagString(parseArgs(["run", "--max-rounds", "12"]).flags, "max-rounds")).toBe("12");
  });
});
