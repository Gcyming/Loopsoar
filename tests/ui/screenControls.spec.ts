import fs from "node:fs";
import path from "node:path";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { ScreenStatusPayload } from "../../packages/contracts/src/screen.ts";
import ScreenControls, { ScreenPanel } from "../../packages/ui/src/ScreenControls.tsx";

const noop = (): void => undefined;

function observingStatus(): ScreenStatusPayload {
  return {
    sessionId: "chat-1",
    phase: "observing",
    runId: "run-1",
    mode: "observe",
    scopeId: "scope-1",
    progress: { frame: 3, observation: 2, processing: "ready", lastCapturedAt: 2_000 },
    metrics: {
      waitMs: 1,
      captureMs: 2,
      maskMs: 3,
      resizeMs: 4,
      gateMs: 1,
      encodeMs: 1,
      totalMs: 12,
    },
    lastReason: "changed",
    model: { location: "local", available: false },
  };
}

describe("屏幕操纵只读控制面板", () => {
  it("空闲时不渲染手动屏幕操作面板，由智能体按对话发起", () => {
    const html = renderToStaticMarkup(React.createElement(ScreenControls));
    expect(html).toBe("");
  });

  it("观察中显示模型位置、已采帧数、处理位置和耗时，并提供停止命令", () => {
    const html = renderToStaticMarkup(
      React.createElement(ScreenPanel, {
        status: observingStatus(),
        onStop: noop,
        onClose: noop,
        busy: false,
        error: "",
      }),
    );
    expect(html).toContain("已采帧");
    expect(html).toContain("3");
    expect(html).toContain("12 ms");
    expect(html).toContain("本地");
    expect(html).toContain("停止屏幕操作");
    expect(html).not.toContain("<img");
  });

  it("运行中确认卡只呈现 allow once 和拒绝", () => {
    const answers: Array<[string, string]> = [];
    const html = renderToStaticMarkup(
      React.createElement(ScreenPanel, {
        status: {
          sessionId: "chat-1",
          phase: "observing",
          runId: "run-1",
          mode: "agent",
          progress: { frame: 1, observation: 1, processing: "approving" },
          pendingApproval: {
            requestId: "req-1",
            target: "确认支付按钮",
            consequence: "支付 12.00",
            expiresAt: Date.now() + 180_000,
          },
          model: { location: "local", available: true, provider: "local", model: "vision" },
        },
        onStop: noop,
        onClose: noop,
        busy: false,
        error: "",
        onAnswer: (requestId, decision) => answers.push([requestId, decision]),
      }),
    );
    expect(html).toContain("代操作");
    expect(html).toContain("需要本机批准");
    expect(html).toContain("确认支付按钮");
    expect(html).toContain("支付 12.00");
    expect(html).toContain("仅允许这一次");
    expect(html).toContain("拒绝");
    expect(html).not.toContain("总是允许");
    expect(answers).toEqual([]);
  });

  it("跨应用移交确认卡同时展示来源字段、具体接收窗口与本地字段预览", () => {
    const html = renderToStaticMarkup(
      React.createElement(ScreenPanel, {
        status: {
          sessionId: "chat-1",
          phase: "observing",
          runId: "run-1",
          mode: "agent",
          progress: { frame: 1, observation: 1, processing: "approving" },
          pendingApproval: {
            requestId: "transfer-approval-1",
            target: "total → 记事本",
            consequence: "将字段 total 追加到备注，不自动发送",
            expiresAt: Date.now() + 180_000,
            transfer: {
              sourceId: "tab-1",
              sourceLabel: "订单表",
              fieldName: "total",
              valuePreview: "128.50",
              destinationId: "win-1",
              destinationLabel: "记事本 · 测试",
              destinationField: "备注",
            },
          },
          model: { location: "local", available: true, provider: "local", model: "vision" },
        },
        onStop: noop,
        onClose: noop,
        busy: false,
        error: "",
        onAnswer: noop,
      }),
    );
    expect(html).toContain("跨应用字段移交");
    expect(html).toContain("订单表");
    expect(html).toContain("total");
    expect(html).toContain("128.50");
    expect(html).toContain("记事本 · 测试");
    expect(html).toContain("备注");
    expect(html).toContain("不会自动发送");
    expect(html).toContain("仅允许这一次");
  });

  it("桌面操作前以问题方式请求本次窗口权限，并明确允许与不允许", () => {
    const html = renderToStaticMarkup(
      React.createElement(ScreenPanel, {
        status: {
          sessionId: "chat-1",
          phase: "observing",
          runId: "run-1",
          mode: "agent",
          progress: { frame: 0, observation: 0, processing: "approving" },
          pendingApproval: {
            requestId: "desktop-permission-1",
            target: "记事本 · 测试",
            consequence: "允许本次运行操作该窗口；停止、切换或接管后立即失效。",
            expiresAt: Date.now() + 180_000,
            desktop: {
              process: "notepad",
              windowTitle: "记事本 · 测试",
            },
          },
          model: { location: "local", available: true, provider: "local", model: "vision" },
        },
        onStop: noop,
        onClose: noop,
        busy: false,
        error: "",
        onAnswer: noop,
      }),
    );
    expect(html).toContain("是否允许 Loopsoar 操作");
    expect(html).toContain("记事本 · 测试");
    expect(html).toContain("允许本次操作");
    expect(html).toContain("不允许");
  });

  it("云端披露卡显示本机遮罩预览与精确模型，只给本次运行批准或拒绝", () => {
    const html = renderToStaticMarkup(
      React.createElement(ScreenPanel, {
        status: {
          sessionId: "chat-1",
          phase: "observing",
          runId: "run-1",
          mode: "agent",
          progress: { frame: 0, observation: 0, processing: "approving" },
          pendingDisclosure: {
            requestId: "disclosure-1",
            provider: "cloud",
            endpoint: "https://api.example/v1/chat/completions",
            model: "vision-a",
            data: "已遮罩画面 + 脱敏语义摘要 + 当前任务目标",
            summary: "任务目标：填写测试表单\n当前观察：表单",
            preview: { mime: "image/jpeg", base64: "AA==" },
            expiresAt: Date.now() + 180_000,
          },
          model: {
            location: "cloud",
            available: true,
            provider: "cloud",
            model: "vision-a",
            vision: true,
          },
        },
        onStop: noop,
        onClose: noop,
        busy: false,
        error: "",
        onAnswer: noop,
      }),
    );
    expect(html).toContain("云端模型披露确认");
    expect(html).toContain("https://api.example/v1/chat/completions");
    expect(html).toContain("data:image/jpeg;base64,AA==");
    expect(html).toContain("仅本次运行允许");
    expect(html).not.toContain("总是允许");
  });

  it("Composer 接入自包含控制入口，所有 API 调用均有契约通道", () => {
    const root = process.cwd();
    const composer = fs.readFileSync(path.join(root, "packages/ui/src/Composer.tsx"), "utf8");
    const controls = fs.readFileSync(path.join(root, "packages/ui/src/ScreenControls.tsx"), "utf8");
    expect(composer).toContain("<ScreenControls />");
    expect(controls).toContain("api.screen.control(");
    expect(controls).toContain("api.screen.answer(");
    expect(controls).toContain('api.on("screen:status"');
    expect(controls).toContain("screenPromptKey(");
    expect(controls).toContain("setOpen(true)");
    expect(controls).not.toContain("api.chat.history(");
    expect(controls).not.toContain("screen.goalPlaceholder");
  });
});
