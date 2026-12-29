import { describe, expect, it } from "vitest";
import {
  ScreenTransferCoordinator,
  transferAllowed,
  type ScreenTransferDestination,
  type ScreenTransferPort,
  type ScreenTransferRequest,
} from "../../packages/services/src/screenTransfer.ts";

const baseRequest: ScreenTransferRequest = {
  runId: "run-1",
  revision: 1,
  epoch: 1,
  sessionId: "session-1",
  sourceId: "tab-1",
  sourceInstance: "tab-instance-1",
  fieldName: "total",
  expectedVersion: "src-v1",
};

const destination: ScreenTransferDestination = {
  id: "win-1",
  instance: "win-instance-1",
  label: "记事本 · 测试",
  fieldName: "备注",
};

function harness(overrides: Partial<ScreenTransferPort> = {}) {
  const calls: string[] = [];
  const appends: Array<{ readonly destination: ScreenTransferDestination; readonly fieldName: string; readonly value: string }> = [];
  let sourceValue = "128.50";
  let sourceVersion = "src-v1";
  let destinationInstance = destination.instance;
  let destinationVersion = 1;
  let approvalExpiresAt = 1_000;
  const port: ScreenTransferPort = {
    async verifySource() {
      calls.push("verify-source");
      return {
        ok: true,
        sourceId: baseRequest.sourceId,
        instance: baseRequest.sourceInstance,
        version: sourceVersion,
        fieldName: baseRequest.fieldName,
        value: sourceValue,
      };
    },
    async cancelSourceInput() {
      calls.push("release-source");
      return { ok: true, cleared: true };
    },
    async chooseDestination() {
      calls.push("choose-destination");
      return { ...destination, instance: destinationInstance };
    },
    async observeDestination() {
      calls.push("observe-destination");
      destinationVersion += 1;
      return {
        ok: true,
        id: destination.id,
        instance: destinationInstance,
        observationVersion: `dst-v${destinationVersion}`,
        fieldName: destination.fieldName,
        editable: true,
      };
    },
    async requestApproval(request, signal) {
      calls.push("approve");
      expect(signal.aborted).toBe(false);
      expect(request.source.value).toBe("128.50");
      return {
        decision: "allowOnce",
        token: "approval-1",
        grant: ["tab-1", "win-1", "total"],
        expiresAt: approvalExpiresAt,
      };
    },
    async consumeApproval() {
      calls.push("consume-approval");
      return true;
    },
    async cancelApproval() {
      calls.push("cancel-approval");
    },
    async appendField(input) {
      calls.push("append");
      appends.push(input);
      return { ok: true, readback: input.value };
    },
    async readBackField() {
      calls.push("readback");
      return sourceValue;
    },
    async clearTemporary() {
      calls.push("clear-temp");
      return true;
    },
    ...overrides,
  };
  return {
    coordinator: new ScreenTransferCoordinator(port, { now: () => 100, id: () => "transfer-1" }),
    port,
    calls,
    appends,
    setSource(value: string, version = sourceVersion) {
      sourceValue = value;
      sourceVersion = version;
    },
    setDestinationInstance(value: string) {
      destinationInstance = value;
    },
    setApprovalExpiry(value: number) {
      approvalExpiresAt = value;
    },
  };
}

describe("ScreenTransfer 字段许可", () => {
  it("许可必须逐项匹配来源、目标和字段，另一个同名窗口不继承", () => {
    expect(transferAllowed("tab1", "win1", "total", ["tab1", "win1", "total"])).toBe(true);
    expect(transferAllowed("tab1", "win2", "total", ["tab1", "win1", "total"])).toBe(false);
    expect(transferAllowed("tab1", "win1", "note", ["tab1", "win1", "total"])).toBe(false);
    expect(transferAllowed("", "win1", "total", ["", "win1", "total"])).toBe(false);
  });

  it("完整顺序执行校验、来源清理、目标选择、一次批准、重验、追加、读回与清除临时值", async () => {
    const h = harness();
    const result = await h.coordinator.run(baseRequest);
    expect(result).toMatchObject({
      status: "done",
      reason: "TRANSFERRED",
      transferred: true,
      fieldName: "total",
      destinationId: "win-1",
    });
    expect(h.calls).toEqual([
      "verify-source",
      "release-source",
      "choose-destination",
      "observe-destination",
      "approve",
      "verify-source",
      "observe-destination",
      "consume-approval",
      "append",
      "readback",
      "clear-temp",
    ]);
    expect(h.appends).toEqual([{ destination, fieldName: "备注", value: "128.50" }]);
  });

  it("本机拒绝批准时零追加、不消费批准", async () => {
    const h = harness({
      async requestApproval() {
        h.calls.push("approve");
        return { decision: "deny" };
      },
    });
    const result = await h.coordinator.run(baseRequest);
    expect(result).toMatchObject({ status: "blocked", reason: "APPROVAL_DENIED", transferred: false });
    expect(h.appends).toEqual([]);
    expect(h.calls).not.toContain("consume-approval");
  });

  it("批准携带的目标窗口与本次选择不一致时不能借用字段许可", async () => {
    const h = harness({
      async requestApproval() {
        h.calls.push("approve");
        return {
          decision: "allowOnce",
          token: "approval-1",
          grant: ["tab-1", "win-2", "total"],
          expiresAt: 1_000,
        };
      },
    });
    const result = await h.coordinator.run(baseRequest);
    expect(result).toMatchObject({ status: "blocked", reason: "TRANSFER_GRANT_MISMATCH" });
    expect(h.calls).not.toContain("consume-approval");
    expect(h.appends).toEqual([]);
  });

  it("来源清理没有回执时不得进入目标选择或批准阶段", async () => {
    const h = harness({
      async cancelSourceInput() {
        h.calls.push("release-source");
        return { ok: true, cleared: false };
      },
    });
    const result = await h.coordinator.run(baseRequest);
    expect(result).toMatchObject({ status: "blocked", reason: "SOURCE_CLEANUP_UNCONFIRMED" });
    expect(h.calls).not.toContain("choose-destination");
    expect(h.appends).toEqual([]);
  });

  it("批准后来源内容变化会烧掉批准并要求重新确认，零追加", async () => {
    let verifies = 0;
    const h = harness({
      async verifySource() {
        verifies += 1;
        h.calls.push("verify-source");
        return {
          ok: true,
          sourceId: baseRequest.sourceId,
          instance: baseRequest.sourceInstance,
          version: verifies === 1 ? "src-v1" : "src-v2",
          fieldName: baseRequest.fieldName,
          value: verifies === 1 ? "128.50" : "999.00",
        };
      },
    });
    const result = await h.coordinator.run(baseRequest);
    expect(result).toMatchObject({ status: "blocked", reason: "SOURCE_CHANGED", transferred: false });
    expect(h.calls).toContain("cancel-approval");
    expect(h.appends).toEqual([]);
  });

  it("批准后目标实例更换时拒绝并把批准作废", async () => {
    let observations = 0;
    const h = harness({
      async observeDestination() {
        observations += 1;
        h.calls.push("observe-destination");
        return {
          ok: true,
          id: destination.id,
          instance: observations === 1 ? destination.instance : "win-instance-2",
          observationVersion: `dst-v${observations}`,
          fieldName: destination.fieldName,
          editable: true,
        };
      },
    });
    const result = await h.coordinator.run(baseRequest);
    expect(result).toMatchObject({ status: "blocked", reason: "DESTINATION_CHANGED" });
    expect(h.calls).toContain("cancel-approval");
    expect(h.appends).toEqual([]);
  });

  it("批准后重新观察的稳定目标即使版本号未变也可继续，避免把权限问题变成机械限制", async () => {
    const h = harness({
      async observeDestination() {
        h.calls.push("observe-destination");
        return {
          ok: true,
          id: destination.id,
          instance: destination.instance,
          observationVersion: "stable-target-v1",
          fieldName: destination.fieldName,
          editable: true,
        };
      },
    });
    const result = await h.coordinator.run(baseRequest);
    expect(result).toMatchObject({ status: "done", reason: "TRANSFERRED", transferred: true });
    expect(h.appends).toHaveLength(1);
  });

  it("批准过期后不再追加并作废批准", async () => {
    const h = harness();
    h.setApprovalExpiry(99);
    const result = await h.coordinator.run(baseRequest);
    expect(result).toMatchObject({ status: "blocked", reason: "APPROVAL_EXPIRED" });
    expect(h.calls).toContain("cancel-approval");
    expect(h.appends).toEqual([]);
  });

  it("追加后读回不一致时报告未验证，但仍清除目标临时值", async () => {
    const h = harness({
      async appendField(input) {
        h.calls.push("append");
        h.appends.push(input);
        return { ok: true, readback: "不同值" };
      },
      async readBackField() {
        h.calls.push("readback");
        return "不同值";
      },
    });
    const result = await h.coordinator.run(baseRequest);
    expect(result).toMatchObject({ status: "unverified", reason: "READBACK_MISMATCH" });
    expect(h.calls).toContain("clear-temp");
  });

  it("追加部分未知时停止后续输入并清理", async () => {
    const h = harness({
      async appendField(input) {
        h.calls.push("append");
        h.appends.push(input);
        return { ok: false, partial: true };
      },
    });
    const result = await h.coordinator.run(baseRequest);
    expect(result).toMatchObject({ status: "unverified", reason: "APPEND_PARTIAL_UNKNOWN" });
    expect(h.calls).toContain("clear-temp");
    expect(h.calls).not.toContain("readback");
  });

  it("非法字段名、空值、超长内容和未批准的目标字段在端口前拒绝", async () => {
    const h = harness();
    await expect(h.coordinator.run({ ...baseRequest, fieldName: "" }))
      .resolves.toMatchObject({ status: "blocked", reason: "INVALID_REQUEST" });
    await expect(h.coordinator.run({ ...baseRequest, expectedVersion: "" }))
      .resolves.toMatchObject({ status: "blocked", reason: "INVALID_REQUEST" });
    expect(h.calls).toEqual([]);

    const badSource = harness({
      async verifySource() {
        return {
          ok: true,
          sourceId: baseRequest.sourceId,
          instance: baseRequest.sourceInstance,
          version: "src-v1",
          fieldName: "total",
          value: "x".repeat(8_193),
        };
      },
    });
    await expect(badSource.coordinator.run(baseRequest))
      .resolves.toMatchObject({ status: "blocked", reason: "SOURCE_INVALID" });
    expect(badSource.calls).not.toContain("choose-destination");
  });

  it("取消信号释放批准并阻止后续追加", async () => {
    const controller = new AbortController();
    const h = harness({
      async requestApproval() {
        h.calls.push("approve");
        controller.abort();
        return {
          decision: "allowOnce",
          token: "approval-1",
          grant: ["tab-1", "win-1", "total"],
          expiresAt: 1_000,
        };
      },
    });
    const result = await h.coordinator.run(baseRequest, controller.signal);
    expect(result).toMatchObject({ status: "cancelled", reason: "ABORTED" });
    expect(h.calls).toContain("cancel-approval");
    expect(h.appends).toEqual([]);
  });
});
