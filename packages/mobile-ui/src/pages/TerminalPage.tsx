/**
 * 终端页：profiles 下拉开终端 + xterm 回显/发送 + history 回放 + 终端环境探测。
 *
 * A7：终端页必须展示 ShellProfileRegistry 探测清单（available 档位 + 缺失项的
 * reason/suggestion），以及 ops_run_code 的 node/python3 状态（/api/runtimes）。
 * v1 resize 诚实语义：本地 fit 到容器，远端 applied=false 时提示一次，不假装成功。
 */
import { useEffect, useMemo, useReducer, useRef } from "react";
import { Icon } from "../icons/index.js";
import { useXterm } from "../hooks/useXterm.js";
import {
  encodeTerminalInputChunks,
  encodeTerminalOpen,
  encodeTerminalProfiles,
  encodeTerminalResize,
  normalizeInputForSend,
} from "../api/terminalApi.js";
import {
  applyTerminalScreenEvent,
  initialTerminalScreenState,
  shouldStartTerminal,
  sortProfiles,
} from "../state/terminalScreen.js";
import type { ShellAvailability, TerminalServerFrame } from "../api/types.js";

const CODE_RUNTIME_KEYS = ["node", "python3"] as const;

function orderRuntimes(runtimes: ShellAvailability[]): ShellAvailability[] {
  return [...runtimes].sort((a, b) => {
    const ai = CODE_RUNTIME_KEYS.indexOf(a.key as (typeof CODE_RUNTIME_KEYS)[number]);
    const bi = CODE_RUNTIME_KEYS.indexOf(b.key as (typeof CODE_RUNTIME_KEYS)[number]);
    const ar = ai === -1 ? Number.MAX_SAFE_INTEGER : ai;
    const br = bi === -1 ? Number.MAX_SAFE_INTEGER : bi;
    if (ar !== br) return ar - br;
    return a.key.localeCompare(b.key);
  });
}

export interface TerminalPageProps {
  send: (raw: string) => boolean;
  connected: boolean;
  subscribe: (cb: (frame: TerminalServerFrame) => void) => () => void;
  activeSessionId: string | null;
  runtimes: ShellAvailability[];
  runtimesLoading: boolean;
  runtimesError: string | null;
  onReloadRuntimes: () => void;
}

export function TerminalPage(props: TerminalPageProps) {
  const { send, connected, subscribe, activeSessionId, runtimes, runtimesLoading, runtimesError, onReloadRuntimes } = props;
  const [screen, dispatch] = useReducer(applyTerminalScreenEvent, undefined, initialTerminalScreenState);
  const terminalIdRef = useRef<string | null>(null);
  terminalIdRef.current = screen.terminalId;
  // 同一 terminalId 的 history 只回放一次：断线重连不重复刷屏，刷新（xterm 为空）仍恢复。
  const historyReplayedRef = useRef<string | null>(null);
  const prevSessionRef = useRef<string | null | undefined>(undefined);

  const xterm = useXterm({
    onResize: (cols, rows) => {
      const terminalId = terminalIdRef.current;
      if (terminalId) send(encodeTerminalResize(terminalId, cols, rows));
    },
  });

  // 切换会话 → 清掉旧终端画面与 adopt 状态（profiles 保留）；终端 socket 会按新
  // sessionId 重建并补发新会话的 state/history。
  useEffect(() => {
    if (prevSessionRef.current === undefined) {
      prevSessionRef.current = activeSessionId;
      return;
    }
    if (prevSessionRef.current === activeSessionId) return;
    prevSessionRef.current = activeSessionId;
    terminalIdRef.current = null;
    historyReplayedRef.current = null;
    xterm.reset();
    dispatch({ kind: "closed" });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeSessionId]);

  // 只归一并发送；回显以远端终端为准（本地再写会变成 eecchhoo 双字）。
  useEffect(() => {
    return xterm.onData((data) => {
      const terminalId = terminalIdRef.current;
      if (terminalId) {
        for (const frame of encodeTerminalInputChunks(terminalId, normalizeInputForSend(data))) {
          send(frame);
        }
      }
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // 帧分发：生命周期进 reducer，data/history 直写 xterm（history 整段回放）。
  useEffect(() => {
    return subscribe((frame) => {
      switch (frame.type) {
        case "terminal.profiles":
          dispatch({ kind: "profiles", profiles: frame.profiles });
          break;
        case "terminal.opened":
          dispatch({ kind: "opened", terminal: frame.terminal });
          break;
        case "terminal.state": {
          const terminalId = frame.terminal.terminalId;
          // 重连/刷新：宿主按 ?sessionId= 补发 state（随后 history）。先同步 adopt id，
          // 紧随其后的 history 帧才能对上；已有 live 终端时 openProfile 不会再新开。
          // 同一会话若还残留多个终端，只 adopt 第一个，其余帧忽略（避免输入错终端）。
          if (terminalIdRef.current === null) {
            terminalIdRef.current = terminalId;
            historyReplayedRef.current = null;
            dispatch({ kind: "state", terminal: frame.terminal });
          } else if (terminalIdRef.current === terminalId) {
            dispatch({ kind: "state", terminal: frame.terminal });
          }
          break;
        }
        case "terminal.history": {
          const terminalId = frame.terminalId;
          if (terminalIdRef.current === null) {
            // history 先于 state 到达（帧序异常/仅补发 history）：同样 adopt，避免输入无主。
            terminalIdRef.current = terminalId;
            historyReplayedRef.current = terminalId;
            xterm.reset();
            xterm.write(frame.data);
            dispatch({ kind: "history", terminalId });
          } else if (terminalIdRef.current === terminalId && historyReplayedRef.current !== terminalId) {
            // 同一 terminalId 的 history 只回放一次：断线重连不重复刷屏；刷新后 xterm 为空时恢复。
            historyReplayedRef.current = terminalId;
            xterm.reset();
            xterm.write(frame.data);
          }
          break;
        }
        case "terminal.data":
          if (frame.terminalId === terminalIdRef.current) xterm.write(frame.data);
          break;
        case "terminal.exit":
          dispatch({ kind: "exit", terminalId: frame.terminalId, code: frame.code, signal: frame.signal ?? undefined });
          break;
        case "terminal.resize_ack":
          dispatch({ kind: "resize_ack", terminalId: frame.terminalId, applied: frame.applied });
          break;
        case "terminal.error":
          dispatch({ kind: "terminal_error", requestId: frame.requestId, code: frame.code, message: frame.message });
          break;
        default:
          break;
      }
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // 终端 WS 连上即请求 profiles；断线重连后可再请求（终端 socket 独立于内核 socket）。
  const profilesConnectedRef = useRef(false);
  useEffect(() => {
    if (!connected) {
      profilesConnectedRef.current = false;
      return;
    }
    if (profilesConnectedRef.current) return;
    profilesConnectedRef.current = true;
    send(encodeTerminalProfiles());
  }, [connected, send]);

  const profiles = useMemo(() => sortProfiles(screen.profiles), [screen.profiles]);
  const orderedRuntimes = useMemo(() => orderRuntimes(runtimes), [runtimes]);

  const openProfile = (profile: string) => {
    // 已有 live 终端（刷新/重连回放的 terminalId）→ 复用，不再发 terminal.open 新建 term-N。
    if (!shouldStartTerminal(screen)) return;
    dispatch({ kind: "open_requested", profile });
    send(
      encodeTerminalOpen({
        profile,
        ...(activeSessionId ? { sessionId: activeSessionId } : {}),
      }),
    );
  };

  return (
    <div className="terminal-page">
      <div className="terminal-toolbar">
        <select
          className="terminal-profiles"
          value={screen.profile}
          onChange={(event) => openProfile(event.target.value)}
        >
          <option value="">{profiles.length > 0 ? "选择 shell…" : "等待可用 shell…"}</option>
          {profiles.map((profile) => (
            <option key={profile.key} value={profile.key} disabled={!profile.available}>
              {profile.label}
              {profile.available ? "" : "（不可用）"}
            </option>
          ))}
        </select>
        {screen.status === "exited" ? (
          <span className="terminal-exit">
            已退出{screen.exitCode !== null ? "（code " + screen.exitCode + "）" : ""}
          </span>
        ) : null}
        {screen.status === "opening" ? <span className="terminal-opening">启动中…</span> : null}
      </div>

      {/*
        默认折叠：这一块有十几个 shell 档位，绝大多数是"不可用"。
        展开着会把终端挤成一条缝，用户要的终端反而看不见。
      */}
      <details className="terminal-env">
        <summary>终端环境探测</summary>
        <div className="terminal-env-section">
          <div className="terminal-env-title">
            <span>Shell 档位</span>
            <span className="terminal-env-src">来自 ShellProfileRegistry</span>
          </div>
          {profiles.length === 0 ? (
            <div className="terminal-env-empty">{connected ? "宿主未返回 shell 清单" : "等待终端连接…"}</div>
          ) : (
            <ul className="terminal-env-list">
              {profiles.map((profile) => (
                <li
                  key={profile.key}
                  className={"terminal-env-item" + (profile.available ? "" : " terminal-env-item-missing")}
                >
                  <span className="terminal-env-mark">
                    <Icon name={profile.available ? "check" : "close"} size={13} />
                  </span>
                  <span className="terminal-env-name">{profile.label}</span>
                  <code className="terminal-env-cmd">{profile.command}</code>
                  {profile.available ? null : (
                    <span className="terminal-env-hint">
                      {profile.reason ? profile.reason + "；" : ""}
                      {profile.suggestion ? "建议：" + profile.suggestion : "建议安装该 shell"}
                    </span>
                  )}
                </li>
              ))}
            </ul>
          )}
        </div>

        <div className="terminal-env-section">
          <div className="terminal-env-title">
            <span>语言运行时（ops_run_code）</span>
            <button type="button" className="terminal-env-reload" disabled={runtimesLoading} onClick={onReloadRuntimes}>
              {runtimesLoading ? "探测中…" : "重新探测"}
            </button>
          </div>
          {runtimesError ? <div className="terminal-error">{runtimesError}</div> : null}
          {orderedRuntimes.length === 0 ? (
            <div className="terminal-env-empty">
              {runtimesLoading ? "正在探测 node/python3…" : "宿主未返回运行时探测（可能是旧版宿主）"}
            </div>
          ) : (
            <ul className="terminal-env-list">
              {orderedRuntimes.map((runtime) => (
                <li
                  key={runtime.key}
                  className={"terminal-env-item" + (runtime.available ? "" : " terminal-env-item-missing")}
                >
                  <span className="terminal-env-mark">
                    <Icon name={runtime.available ? "check" : "close"} size={13} />
                  </span>
                  <span className="terminal-env-name">{runtime.label}</span>
                  <code className="terminal-env-cmd">{runtime.command}</code>
                  {runtime.available ? null : (
                    <span className="terminal-env-hint">
                      {runtime.reason ? runtime.reason + "；" : ""}
                      {runtime.suggestion ? "建议：" + runtime.suggestion : "建议安装该运行时"}
                    </span>
                  )}
                </li>
              ))}
            </ul>
          )}
        </div>
      </details>

      {screen.resizeNoticeShown ? (
        <div className="terminal-notice">ℹ️ 远端暂不支持跟随手机屏幕调整行列，输出仍按已设行列。</div>
      ) : null}
      {screen.error ? <div className="terminal-error">{screen.error}</div> : null}
      <div className="terminal-host" ref={xterm.containerRef} data-no-swipe="" />
      {/*
        移动端软键盘没有 Ctrl / Esc / Tab / 方向键——没有这一行，终端在手机上只能跑
        "一条命令 + 回车"，用不了 vim、补全、历史。这些都是标准 ANSI 序列，
        直接写进终端输入即可（与真实按键完全等价）。
      */}
      <div className="terminal-keys">
        {[
          { label: "Esc", seq: "\u001b" },
          { label: "Tab", seq: "\t" },
          { label: "↑", seq: "\u001b[A" },
          { label: "↓", seq: "\u001b[B" },
          { label: "←", seq: "\u001b[D" },
          { label: "→", seq: "\u001b[C" },
          { label: "Ctrl-C", seq: "\u0003" },
          { label: "Ctrl-D", seq: "\u0004" },
          { label: "Ctrl-Z", seq: "\u001a" },
          { label: "Ctrl-L", seq: "\u000c" },
          { label: "Ctrl-R", seq: "\u0012" },
        ].map((key) => (
          <button
            key={key.label}
            type="button"
            className="terminal-key"
            onClick={() => {
              const terminalId = terminalIdRef.current;
              if (!terminalId) return;
              for (const frame of encodeTerminalInputChunks(terminalId, key.seq)) send(frame);
            }}
          >
            {key.label}
          </button>
        ))}
      </div>
    </div>
  );
}
