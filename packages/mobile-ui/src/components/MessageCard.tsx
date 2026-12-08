/**
 * 消息卡：正文 + 时间线步骤卡（思考可折叠 / 工具三态 / 引导高亮）。
 * 纯展示组件——状态流转全部来自 reducer，本地零推导。
 */
import { Icon } from "../icons/index.js";
import { ProductPanel } from "./ProductPanel.js";
import { collectPrimaryProducts, stripDiffMarkers } from "../state/products.js";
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
          {/*
            工具结果里可能内嵌 diff 载荷（file_write 写入的 base64 标记）。
            展示前必须剥掉：否则用户会在工具卡里看到一长串 base64，
            而它本该只出现在下面的「本轮产物」里。
          */}
          {step.result ? (
            <pre className="msg-card-step-text msg-card-tool-result">{stripDiffMarkers(step.result)}</pre>
          ) : null}
        </div>
      );
    case "compress": {
      /**
       * 压缩节点：与 bash 工具同形——「上下文压缩（运行中）」→「压缩完成」。
       *
       * 为什么值得单独一个视觉节点：压缩是"看不见的信息损益"，
       * 只写在消息顶部时用户不知道它发生在第几步、之后模型还能不能记住前面的结论。
       */
      const start = step.phase === "start";
      const detail = start
        ? typeof step.beforeTokens === "number"
          ? formatTokens(step.beforeTokens) + " tokens"
          : ""
        : typeof step.afterTokens === "number"
          ? formatTokens(step.beforeTokens ?? 0) + " → " + formatTokens(step.afterTokens) + " tokens"
          : "";
      return (
        <div className={"msg-card-step msg-card-compress" + (start ? "" : " is-done")}>
          <div className="msg-card-compress-head">
            <Icon name={start ? "compact" : "check"} size={13} />
            <span className="msg-card-compress-kind">{start ? "上下文压缩" : "压缩完成"}</span>
            {start ? <span className="msg-card-compress-state">进行中</span> : null}
            {detail ? <span className="msg-card-compress-tag">{detail}</span> : null}
          </div>
          <div className="msg-card-compress-text">{step.text}</div>
        </div>
      );
    }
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
/** token 数的可读写法：12800 → 12.8k（超过一万才缩写，小数字照原样更好认）。 */
function formatTokens(value: number): string {
  if (!Number.isFinite(value) || value < 0) return "0";
  if (value < 10_000) return String(Math.round(value));
  return (value / 1000).toFixed(value < 100_000 ? 1 : 0) + "k";
}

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
  const streaming = message.status === "streaming";
  const hasText = Boolean(message.text && message.text.trim());
  const allSteps = message.timeline ?? [];
  /**
   * 思考历程 = **一条消息的全部过程步骤**，按发生顺序（思考 → 工具 → 思考 → 正文增量）。
   *
   * 之前是"思考在上、工具在下面"两段分开渲染：读起来像两件不相干的事，
   * 而且工具调用明明发生在思考中间，却被排到正文之后。
   * PC 的 Timeline 只有一个 think-card，内部按时间线排全部步骤——这里改成同构。
   */
  /**
   * 结束后丢掉 body 步骤：权威正文在下方渲染，留着就会同一段内容出现两次。
   * 但**没有权威正文时保留**（被中止/出错的轮次只有 body 增量）——否则那段内容会凭空消失。
   */
  const steps = streaming || !hasText ? allSteps : allSteps.filter((step) => step.kind !== "body");
  /**
   * 正文后置闸门（与 PC 的 stream-gate 同一设计）：
   * 流式期间正文**不开闸**，只在思考卡里以 body 节点滚动出现；
   * 本轮结束后才把权威正文（message.text）放到卡片下方。
   * 之前正文和思考同时往下长，用户看到"思考还没结束，正文先出来了"。
   */
  const showBody = !streaming && hasText;
  const showStreamGate = streaming && message.role === "assistant";
  const stepCount = steps.filter((step) => step.kind !== "body").length;
  /**
   * 本轮产物：只在**结束后**统计（流式期间文件还在写，展示出来只会不停跳）。
   * 只取主要的几个（见 state/products.ts 的选择策略），其余折叠成一行计数。
   */
  const products = !streaming && message.role === "assistant" ? collectPrimaryProducts(allSteps) : { items: [], hidden: 0 };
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
        思考历程：**一个折叠卡装全部步骤**（思考/工具/引导/待办/流式正文），按发生顺序。
        流式时默认展开（用户要看着它在动），结束后折叠（不占地方）。
      */}
      {steps.length > 0 ? (
        <details className="msg-card-thinkgroup" open={streaming}>
          <summary>
            <Icon name="think" size={14} />
            <span>思考过程</span>
            {stepCount > 0 ? <span className="msg-card-thinkgroup-count">{stepCount} 步</span> : null}
          </summary>
          <div className="msg-card-thinkgroup-body">
            {steps.map((step, index) => (
              <TimelineItem key={index} step={step} />
            ))}
          </div>
        </details>
      ) : null}
      {/*
        正文后置闸门：流式期间不给正文开口子，只显示阶段提示；
        结束后才把权威正文放到下面（此时步骤里的 body 节点已过滤掉，不会重复）。
      */}
      {showStreamGate ? (
        <div className="msg-card-gate">
          <span className="msg-card-gate-dot" />
          <span className="msg-card-gate-dot" />
          <span className="msg-card-gate-dot" />
        </div>
      ) : null}
      {showBody ? (
        <div className="msg-card-text msg-card-markdown">{renderMarkdown(message.text)}</div>
      ) : null}
      {/* 产物紧跟在正文之后：它是这一轮的"结果"，不该埋在思考历程中间。 */}
      {products.items.length > 0 ? <ProductPanel products={products} /> : null}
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
