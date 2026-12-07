/**
 * 消息卡：正文 + 时间线步骤卡（思考可折叠 / 工具三态 / 引导高亮）。
 * 纯展示组件——状态流转全部来自 reducer，本地零推导。
 */
import { Icon } from "../icons/index.js";
import { renderMarkdown } from "./Markdown.js";
import type { MobileChatMessage, MobileTimelineStep } from "../api/types.js";

function statusLabel(message: MobileChatMessage): string {
  if (message.status === "streaming") return "";
  if (message.status === "error") return "失败";
  if (message.interrupted) return "已中断";
  return "";
}

type ToolStep = Extract<MobileTimelineStep, { kind: "tool" }>;

function ToolStateIcon({ step }: { step: ToolStep }) {
  if (step.state === "running") {
    return <Icon name="clock" size={15} className="text-ember" />;
  }
  if (step.ok === false) {
    return <Icon name="warning" size={15} />;
  }
  return <Icon name="check" size={15} />;
}

function TimelineItem({ step }: { step: MobileTimelineStep }) {
  switch (step.kind) {
    case "think":
      return (
        <details className="msg-card-step msg-card-think" open={false}>
          <summary>
            <Icon name="think" size={14} />
            思考过程
          </summary>
          <pre className="msg-card-step-text">{step.text}</pre>
        </details>
      );
    case "body":
      // 流式正文也走 markdown：否则用户会看到 "## 标题" 与 "**粗体**" 原样出现，
      // 而最终态又是渲染过的，滚动过程中像"忽然变了个样"。
      return (
        <div className="msg-card-step msg-card-body">
          <div className="msg-card-markdown">{renderMarkdown(step.text)}</div>
        </div>
      );
    case "steer":
      return (
        <div className="msg-card-step msg-card-steer">
          <span className="msg-card-steer-label">
            <Icon name="steer" size={13} />
            引导
          </span>
          <span>{step.text}</span>
        </div>
      );
    case "tool":
      return (
        <div className={`msg-card-step msg-card-tool ${step.ok === false ? "msg-card-tool-failed" : ""}`}>
          <div className="msg-card-tool-head">
            <ToolStateIcon step={step} />
            <span className="msg-card-tool-name">{step.label || step.name}</span>
            {step.state === "running" ? <span className="msg-card-tool-state">运行中</span> : null}
          </div>
          {step.detail ? <pre className="msg-card-step-text msg-card-tool-detail">{step.detail}</pre> : null}
          {step.result ? <pre className="msg-card-step-text msg-card-tool-result">{step.result}</pre> : null}
        </div>
      );
    case "todo":
      return (
        <div className="msg-card-step msg-card-todo">
          <span>{step.text}</span>
        </div>
      );
    case "plan":
    default:
      return null;
  }
}

/**
 * 消息时间：只在**今天之前**显示日期，今天的只显示时刻。
 *
 * 为什么不全显示日期：手机屏幕窄，每条都顶一行 "2026-12-07 18:47" 会把正文推下去，
 * 而今天的对话里具体几点往往比哪天更有用。
 */
function formatStamp(ts: number | undefined): string {
  if (!ts || !Number.isFinite(ts)) return "";
  const date = new Date(ts);
  const now = new Date();
  const sameDay =
    date.getFullYear() === now.getFullYear() &&
    date.getMonth() === now.getMonth() &&
    date.getDate() === now.getDate();
  const pad = (n: number): string => (n < 10 ? "0" + n : String(n));
  const time = pad(date.getHours()) + ":" + pad(date.getMinutes());
  if (sameDay) return time;
  const sameYear = date.getFullYear() === now.getFullYear();
  const day = (sameYear ? "" : date.getFullYear() + "-") + pad(date.getMonth() + 1) + "-" + pad(date.getDate());
  return day + " " + time;
}

export function MessageCard({ message }: { message: MobileChatMessage }) {
  const badge = statusLabel(message);
  const stamp = formatStamp(message.createdAt);
  // 正文权威（finalText / delta 累积）已由 message.text 渲染；timeline 的 body 步骤
  // 只是流式中间态镜像，有正文时跳过以免出现两份相同内容。
  const hasText = Boolean(message.text && message.text.trim());
  const steps = (message.timeline ?? []).filter((step) => step.kind !== "body" || !hasText);
  return (
    <article className={`msg-card ${message.role === "user" ? "msg-card-user" : "msg-card-assistant"}`}>
      {message.compressNote ? (
        <div className="msg-card-compaction">
          <Icon name="compact" size={13} />
          {message.compressNote}
        </div>
      ) : null}
      {message.text ? (
        <div className="msg-card-text msg-card-markdown">{renderMarkdown(message.text)}</div>
      ) : null}
      {steps.map((step, index) => (
        <TimelineItem key={index} step={step} />
      ))}
      {message.errorText ? (
        <div className="msg-card-error">
          <Icon name="warning" size={14} />
          {message.errorText}
        </div>
      ) : null}
      {badge ? <span className="msg-card-badge">{badge}</span> : null}
      {stamp ? <time className="msg-card-time" dateTime={new Date(message.createdAt ?? 0).toISOString()}>{stamp}</time> : null}
    </article>
  );
}
