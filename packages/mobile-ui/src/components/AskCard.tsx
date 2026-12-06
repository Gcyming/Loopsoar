/**
 * 询问卡：header / question / options 快捷答案 + 自由输入 + 跳过。
 * 提交成功后卡片转「已回答」，不再接受输入（避免重复投票）。
 */
import { useState } from "react";
import { Icon } from "../icons/index.js";
import type { AskEntry } from "../state/askStore.js";

export interface AskCardProps {
  entry: AskEntry;
  busy: boolean;
  onRespond: (requestId: string, answer: string, skipped?: boolean) => void;
}

function AskTitle({ label }: { label: string }) {
  return (
    <span className="ask-card-title">
      <Icon name="help" size={15} className="text-ember" />
      {label}
    </span>
  );
}

export function AskCard({ entry, busy, onRespond }: AskCardProps) {
  const [text, setText] = useState("");
  const { request, answered, answer } = entry;

  if (answered) {
    return (
      <article className="ask-card ask-card-answered">
        <div className="ask-card-head">
          <AskTitle label={request.header ?? "需要你确认"} />
          <span className="ask-card-done">
            <Icon name="check" size={13} />
            已回答
          </span>
        </div>
        <div className="ask-card-question">{request.question}</div>
        {answer ? <div className="ask-card-answer">你的答复：{answer}</div> : null}
      </article>
    );
  }

  const submit = (value: string, skipped?: boolean) => {
    if (busy) return;
    onRespond(request.requestId, value, skipped);
  };

  return (
    <article className="ask-card">
      <div className="ask-card-head">
        <AskTitle label={request.header ?? "需要你确认"} />
      </div>
      <div className="ask-card-question">{request.question}</div>
      {request.options && request.options.length > 0 ? (
        <div className="ask-card-options">
          {request.options.map((option) => (
            <button
              key={option}
              type="button"
              className="ask-card-option"
              disabled={busy}
              onClick={() => submit(option)}
            >
              {option}
            </button>
          ))}
        </div>
      ) : null}
      <div className="ask-card-input-row">
        <input
          className="ask-card-input"
          value={text}
          placeholder="输入答复…"
          disabled={busy}
          onChange={(event) => setText(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter" && text.trim()) {
              event.preventDefault();
              submit(text);
            }
          }}
        />
        <button
          type="button"
          className="ask-card-submit"
          disabled={busy || !text.trim()}
          onClick={() => submit(text)}
        >
          {busy ? "提交中…" : "回答"}
        </button>
      </div>
      <button type="button" className="ask-card-skip" disabled={busy} onClick={() => submit("", true)}>
        跳过
      </button>
    </article>
  );
}
