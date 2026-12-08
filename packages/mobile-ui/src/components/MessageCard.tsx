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

/** 消息上的动作（对齐 PC 的 ChatMessageView）：回滚到这里 / 从这里分叉 / 复制。 */
export interface MessageActions {
  /** 回滚到这条用户消息（删掉它之后的对话，正文放回输入框）。生成中不可用。 */
  onRollback?: (messageId: string) => void;
  /** 从这条消息处开分支。 */
  onFork?: (messageId: string) => void;
  /** 复制正文。 */
  onCopy?: (text: string) => void;
}

export function MessageCard({ message, actions }: { message: MobileChatMessage; actions?: MessageActions }) {
  const badge = statusLabel(message);
  const stamp = formatStamp(message.createdAt);
  // 正文权威（finalText / delta 累积）已由 message.text 渲染；timeline 的 body 步骤
  // 只是流式中间态镜像，有正文时跳过以免出现两份相同内容。
  const hasText = Boolean(message.text && message.text.trim());
  const steps = (message.timeline ?? []).filter((step) => step.kind !== "body" || !hasText);
  return (
    <article className={`msg-card ${message.role === "user" ? "msg-card-user" : "msg-card-assistant"}`}>
      {/* 气泡只装内容；动作行在气泡外面（见下方 .msg-card-foot） */}
      <div className="msg-card-bubble">
      {message.compressNote ? (
        <div className="msg-card-compaction">
          <Icon name="compact" size={13} />
          {message.compressNote}
        </div>
      ) : null}
      {/*
        顺序与 PC 对齐：**思考在上、正文在下**。
        之前是正文先渲染、时间线步骤（含思考）跟在后面，读起来像"先给结论再补理由"，
        与 PC 的 think-card → 分隔线 → 正文 完全相反。
        实现上不移动步骤本身，只把 think 步骤提前渲染，其余（工具/引导/待办）留在正文下方。
      */}
      {steps.filter((step) => step.kind === "think").map((step, index) => (
        <TimelineItem key={"think-" + index} step={step} />
      ))}
      {message.text ? (
        <div className="msg-card-text msg-card-markdown">{renderMarkdown(message.text)}</div>
      ) : null}
      {steps.filter((step) => step.kind !== "think").map((step, index) => (
        <TimelineItem key={"step-" + index} step={step} />
      ))}
      {message.errorText ? (
        <div className="msg-card-error">
          <Icon name="warning" size={14} />
          {message.errorText}
        </div>
      ) : null}
      {badge ? <span className="msg-card-badge">{badge}</span> : null}
      </div>
      {/*
        动作行在气泡**外面**（气泡容器只有正文/思考/错误），时间戳与按钮同处一行且退到右侧。
        之前按钮塞在气泡内部一块半透明区域里，视觉上像是消息内容的一部分，
        用户会误以为那是"消息里的某个标记"而不是可点的操作。
      */}
      <div className="msg-card-foot">
        {actions && message.status !== "streaming" ? (
          <div className="msg-card-actions">
            {actions.onCopy && message.text ? (
              <button type="button" className="msg-action" onClick={() => actions.onCopy!(message.text)} aria-label="复制" title="复制正文">
                <Icon name="copy" size={13} />
              </button>
            ) : null}
            {message.role === "user" && actions.onRollback ? (
              <button
                type="button"
                className="msg-action"
                onClick={() => actions.onRollback!(message.id)}
                aria-label="回滚到这里"
                title="删掉这条之后的对话，正文放回输入框"
              >
                {/* 回滚用「逆时针回转箭头」（history），与复制（两张纸）形状完全不同。
                    之前用 restore（方框+拐角），缩到 13px 时和复制的方框几乎分不出来。 */}
                <Icon name="history" size={13} />
              </button>
            ) : null}
            {actions.onFork ? (
              <button
                type="button"
                className="msg-action"
                onClick={() => actions.onFork!(message.id)}
                aria-label="从这里分叉"
                title="保留当前会话，另开一条分支"
              >
                <Icon name="branch" size={13} />
              </button>
            ) : null}
          </div>
        ) : null}
        {stamp ? <time className="msg-card-time" dateTime={new Date(message.createdAt ?? 0).toISOString()}>{stamp}</time> : null}
      </div>
    </article>
  );
}
