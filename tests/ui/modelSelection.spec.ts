/** 选择内置模型必须同时绑定所属内置执行者，顺序不能反。 */
import { describe, expect, it } from "vitest";
import { chooseBuiltinModel } from "../../packages/ui/src/modelSelection.ts";

describe("内置模型选择动作", () => {
  it("先确认内置执行者，再切换供应商模型", () => {
    const order: string[] = [];
    chooseBuiltinModel("loopsoar", "subq-savant-1.4-free", "opencode-go", {
      onChooseAgent: (agentId) => order.push(`agent:${agentId}`),
      onChooseModel: (modelId, providerId) => order.push(`model:${providerId}/${modelId}`),
    });

    expect(order).toEqual([
      "agent:loopsoar",
      "model:opencode-go/subq-savant-1.4-free",
    ]);
  });
});
