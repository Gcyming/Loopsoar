/**
 * 询问卡：ask/request 入队 → 用户答复 → POST /api/ask/respond（失败回落 WS ask/respond）。
 * 答复成功后卡片保留为「已回答」，ask/resolved 表示任意端已处理。
 */
import { useCallback, useEffect, useMemo, useReducer, useRef, useState } from "react";
import type { AskApi } from "../api/askApi.js";
import type { HostServerFrame } from "../api/types.js";
import {
  activeAskForSession,
  applyAskStoreEvent,
  createAskStoreState,
  type AskEntry,
} from "../state/askStore.js";

export interface UseAskOptions {
  api: AskApi | null;
  sessionId: string | null;
  enabled: boolean;
  subscribeFrames: (listener: (frame: HostServerFrame) => void) => () => void;
  sendRaw: (raw: string) => boolean;
}

export interface AskHandle {
  active: AskEntry | null;
  busy: boolean;
  error: string | null;
  handleFrame: (frame: HostServerFrame) => void;
  respond: (requestId: string, answer: string, skipped?: boolean) => Promise<boolean>;
  clearError: () => void;
}

export function useAsk(options: UseAskOptions): AskHandle {
  const { api, sessionId, enabled, subscribeFrames, sendRaw } = options;
  const [state, dispatch] = useReducer(applyAskStoreEvent, undefined, createAskStoreState);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const handleFrame = useCallback((frame: HostServerFrame) => {
    if (frame.type === "ask/request") {
      dispatch({ type: "requested", request: frame.request });
    } else if (frame.type === "ask/resolved") {
      dispatch({ type: "resolved", requestId: frame.requestId });
    }
  }, []);

  useEffect(() => {
    if (!enabled) return;
    return subscribeFrames(handleFrame);
  }, [enabled, subscribeFrames, handleFrame]);

  const apiRef = useRef(api);
  apiRef.current = api;
  const sendRawRef = useRef(sendRaw);
  sendRawRef.current = sendRaw;

  const respond = useCallback(
    async (requestId: string, answer: string, skipped?: boolean): Promise<boolean> => {
      setBusyId(requestId);
      setError(null);
      const text = answer.trim();
      try {
        const current = apiRef.current;
        if (current) {
          await current.respond(requestId, text, skipped);
          dispatch({ type: "answered", requestId, answer: text });
          return true;
        }
        throw new Error("询问接口未就绪");
      } catch (err) {
        // HTTP 不可用（旧宿主）时走 WS 兜底。
        const sent = sendRawRef.current(
          JSON.stringify({ type: "ask/respond", requestId, answer: text, skipped: skipped ?? false }),
        );
        if (sent) {
          dispatch({ type: "answered", requestId, answer: text });
          return true;
        }
        setError(`答复失败：${err instanceof Error ? err.message : String(err)}`);
        return false;
      } finally {
        setBusyId(null);
      }
    },
    [],
  );

  const clearError = useCallback(() => setError(null), []);
  const active = useMemo(() => activeAskForSession(state, sessionId), [state, sessionId]);

  return { active, busy: busyId !== null, error, handleFrame, respond, clearError };
}
