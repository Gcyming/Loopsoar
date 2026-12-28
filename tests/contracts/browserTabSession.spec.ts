/**
 * 标签 ↔ 会话绑定是受信 IPC，不是渲染层私有 Map。
 * schema 只接受合法会话 id 或 null（清空绑定），生成清单也必须暴露这条通道。
 */
import { describe, expect, it } from "vitest";
import { BrowserTabSessionSchema } from "../../packages/contracts/src/validators.ts";
import { IPC_CHANNELS } from "../../packages/contracts/gen/ipc.ts";

describe("browser:bindTabSession 契约", () => {
  it("接受合法 tabId + 会话 id，也允许 null 清空绑定", () => {
    expect(BrowserTabSessionSchema.parse({ tabId: "tab-1", sessionId: "sess-alpha" })).toEqual({
      tabId: "tab-1",
      sessionId: "sess-alpha",
    });
    expect(BrowserTabSessionSchema.parse({ tabId: "tab-1", sessionId: null })).toEqual({
      tabId: "tab-1",
      sessionId: null,
    });
  });

  it("拒绝路径穿越形态的会话 id 与空 tabId", () => {
    expect(BrowserTabSessionSchema.safeParse({ tabId: "tab-1", sessionId: "../escape" }).success).toBe(false);
    expect(BrowserTabSessionSchema.safeParse({ tabId: "", sessionId: "sess-alpha" }).success).toBe(false);
  });

  it("生成 IPC 清单包含绑定通道", () => {
    expect(IPC_CHANNELS).toHaveProperty("browser:bindTabSession");
  });
});
