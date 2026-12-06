/**
 * 审批卡：工具名 + 目标 + 理由 + 一键三选。
 * 移动端是 voters 之一（宿主权限 voters=["ui","mobile"]），三键常显；
 * 结局三选一：本端 allow/deny、桌面端先结算（收到 approval/resolved 后卡消失）、
 * 超时（宿主默认 5 分钟）按拒绝结算——这里只提示，不在前端做倒计时逻辑。
 */
import { Icon } from "../icons/index.js";
import type { ApprovalChoice, ApprovalRequestView } from "../api/types.js";

const CHOICE_LABELS: Record<ApprovalChoice, string> = {
  "allow-once": "允许一次",
  "allow-session": "本会话允许",
  deny: "拒绝",
};

export interface ApprovalCardProps {
  pending: ApprovalRequestView;
  busy: boolean;
  onRespond: (requestId: string, choice: ApprovalChoice) => void;
}

export function ApprovalCard({ pending, busy, onRespond }: ApprovalCardProps) {
  return (
    <article className="approval-card" data-request-id={pending.requestId}>
      <div className="approval-card-head">
        <span className="approval-card-tool">
          <Icon name="warning" size={15} className="text-ember" />
          {pending.toolName}
        </span>
        {pending.kind ? <span className="approval-card-kind">{pending.kind}</span> : null}
        {pending.category ? <span className="approval-card-kind">{pending.category}</span> : null}
      </div>
      {pending.target ? <div className="approval-card-target">{pending.target}</div> : null}
      {pending.reason ? <div className="approval-card-reason">{pending.reason}</div> : null}
      <div className="approval-card-timeout">5 分钟内未处理将按拒绝结算</div>
      <div className="approval-card-actions">
        {(Object.keys(CHOICE_LABELS) as ApprovalChoice[]).map((choice) => (
          <button
            key={choice}
            type="button"
            className={`approval-card-btn ${choice === "deny" ? "approval-card-btn-deny" : ""}`}
            disabled={busy}
            onClick={() => onRespond(pending.requestId, choice)}
          >
            {CHOICE_LABELS[choice]}
          </button>
        ))}
      </div>
    </article>
  );
}
