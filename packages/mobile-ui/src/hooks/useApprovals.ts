/**
 * 审批流 hook：WS 广播驱动收件箱 + HTTP 一键决策。
 *
 * 与桌面双轨不同，移动端没有"待审批整表"接口：宿主在 WS 建连/重连时补发未决
 * approval/request（同 requestId），因此入队幂等即可；approval/resolved 广播表示
 * 任意 voter（桌面/移动/超时）已结算，直接出队。
 */
import { useCallback, useEffect, useReducer, useRef, useState } from "react";
import type { ApprovalApi } from "../api/approvalApi.js";
import type { ApprovalChoice, ApprovalRequestView, HostServerFrame } from "../api/types.js";
import { applyApprovalStoreEvent, createApprovalStoreState } from "../state/approvalStore.js";

export interface UseApprovalsOptions {
  api: ApprovalApi | null;
}

export interface ApprovalsHandle {
  pending: ApprovalRequestView[];
  /** 正在提交表决的 requestId（只锁该卡片按钮）。 */
  busyId: string | null;
  error: string | null;
  /** 页面在 WS onFrame 里对 approval 帧调用（其余帧忽略）。 */
  handleFrame: (frame: HostServerFrame) => void;
  /** 返回 true = 本次表决被接受（已结算），false = 已被他人/超时处理。 */
  respond: (requestId: string, choice: ApprovalChoice, customReason?: string) => Promise<boolean>;
  clearError: () => void;
}

export function useApprovals(options: UseApprovalsOptions): ApprovalsHandle {
  const [state, dispatch] = useReducer(
    applyApprovalStoreEvent,
    undefined,
    createApprovalStoreState,
  );
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const handleFrame = useCallback((frame: HostServerFrame) => {
    if (frame.type === "approval/request") {
      dispatch({ type: "requested", request: frame.request });
    } else if (frame.type === "approval/resolved") {
      dispatch({ type: "resolved", requestId: frame.requestId });
    } else if (frame.type === "approval/result" && frame.resolved) {
      dispatch({ type: "resolved", requestId: frame.requestId });
    }
  }, []);

  const apiRef = useRef(options.api);
  apiRef.current = options.api;

  const respond = useCallback(
    async (requestId: string, choice: ApprovalChoice, customReason?: string): Promise<boolean> => {
      const current = apiRef.current;
      if (!current) return false;
      setError(null);
      setBusyId(requestId);
      try {
        const result = await current.respond(requestId, choice, customReason);
        if (result.resolved) {
          dispatch({ type: "resolved", requestId });
          return true;
        }
        setError("审批已结束（可能已超时或由其他端处理）");
        return false;
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err));
        return false;
      } finally {
        setBusyId(null);
      }
    },
    [],
  );

  const clearError = useCallback(() => setError(null), []);

  // 配对失效/登出时清空收件箱（api 置 null 的场景）。
  useEffect(() => {
    if (options.api) return;
    dispatch({ type: "clear" });
  }, [options.api]);

  return { pending: state.pending, busyId, error, handleFrame, respond, clearError };
}
