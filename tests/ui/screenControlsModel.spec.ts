import { describe, expect, it } from "vitest";
import { screenPromptKey } from "../../packages/ui/src/screenControlsModel.ts";

describe("屏幕操作运行态提示模型", () => {
  it("新的权限或云端披露请求会生成独立提示键", () => {
    expect(screenPromptKey({
      sessionId: "s1",
      phase: "observing",
      pendingDisclosure: {
        requestId: "disc-1",
        endpoint: "https://api.example/v1",
        model: "vision",
        data: "masked",
        summary: "summary",
        preview: { mime: "image/jpeg", base64: "AA==" },
        expiresAt: 1,
      },
    })).toBe("disclosure:disc-1");
    expect(screenPromptKey({
      sessionId: "s1",
      phase: "observing",
      pendingApproval: { requestId: "approval-1", target: "保存", consequence: "写入", expiresAt: 1 },
    })).toBe("approval:approval-1");
    expect(screenPromptKey({ sessionId: "s1", phase: "observing" })).toBeNull();
  });
});
