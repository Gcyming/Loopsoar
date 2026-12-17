/**
 * 关闭窗口策略：默认值必须是「最小化到托盘」，且老配置只迁移一次。
 *
 * 这两个断言直接对应线上故障：
 *   · 默认值是 quit → 用户从没改过设置，点关闭就退出（本次修复的主因之一）；
 *   · 迁移只做一次 → 用户在设置里明确选了「直接退出」之后不该被反复改回托盘。
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { DEFAULT_PREFERENCES, mergePreferences } from "../../packages/core/src/preferences.ts";
import { loadPreferences, savePreferencesPatch } from "../../packages/shell/src/main/domains/settings.ts";

let dir = "";

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "loopsoar-close-"));
});

afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true });
});

describe("关闭窗口策略", () => {
  it("默认是 tray（关闭 = 最小化到托盘）", () => {
    expect(DEFAULT_PREFERENCES.closeBehavior).toBe("tray");
    expect(mergePreferences({}).closeBehavior).toBe("tray");
  });

  it("老配置里的显式 quit 会被迁移成 tray，且只迁移一次", () => {
    const file = path.join(dir, "preferences.json");
    fs.writeFileSync(file, JSON.stringify({ closeBehavior: "quit" }), "utf8");
    expect(loadPreferences(dir).closeBehavior).toBe("tray");
    // 迁移标记已写入，用户随后明确选择「直接退出」必须被尊重
    savePreferencesPatch(dir, { closeBehavior: "quit" });
    expect(loadPreferences(dir).closeBehavior).toBe("quit");
  });

  it("没有配置文件时也返回 tray（首次启动）", () => {
    expect(loadPreferences(dir).closeBehavior).toBe("tray");
  });
});
