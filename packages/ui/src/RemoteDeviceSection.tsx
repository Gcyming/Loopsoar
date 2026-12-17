/**
 * 设置 · 远程与设备（桌面端）。
 *
 * 这一页是「被控机器」的控制面，只有三个真实动作：
 *   1. 看档位 / 降档（安全方向永远免费）；
 *   2. **批准**升到全权——批准码就显示在这里，因为它只对坐在这台机器前的人可见；
 *   3. 管设备（一次性配对码、吊销）与解锁定。
 *
 * 为什么批准码可以显示在 UI 上：批准的全部意义是「只有能交互访问这台机器的人才能升档」，
 * 页面本身已经证明了这个前提。码不进任何网络响应（status() 不含 code），
 * 所以「远程侧拿到码」这条路不存在——它连字段都看不到。
 */
import React, { useCallback, useEffect, useState } from "react";
import { BADGE, BRAND } from "./theme.js";
import { Btn, Head, S, Toggle } from "./settingsUi.js";
import { useT } from "./i18n.js";
import type { LoopsoarAPI } from "./types.js";

type Mode = "view" | "chat" | "full";

interface DeviceStatus {
  mode: Mode;
  label: string;
  desc: string;
  level: number;
  since: number;
  idleTimeoutMs: number;
  pending: { requestedAt: number; expiresAt: number; requester?: string } | null;
  pendingCode?: string | null;
  pairing: { code: string; expiresAt: number } | null;
  devices: { id: string; label: string; pairedAt: number; lastSeenAt: number | null; revokedAt: number | null }[];
  lockout: { locked: boolean; failures: number; maxFailures: number; remaining: number; lockedAt: number | null };
  /** 远程网关（对外入口）实时状态；未装配时为 null。 */
  gateway: { enabled: boolean; running: boolean; url: string | null; port: number | null; lastError: string | null; execEnabled?: boolean } | null;
  dir: string;
}

const MODE_TINT: Record<Mode, React.CSSProperties> = {
  view: { background: "#3a3f46", color: "#d8dde3" },
  chat: { background: "#5a4a17", color: "#f0d48a" },
  full: { background: "#5a1f1f", color: "#f3a6a6" },
};

function stamp(ms: number | null | undefined): string {
  if (!ms) return "—";
  const d = new Date(ms);
  const pad = (n: number) => String(n).padStart(2, "0");
  return d.getFullYear() + "-" + pad(d.getMonth() + 1) + "-" + pad(d.getDate()) + " " + pad(d.getHours()) + ":" + pad(d.getMinutes());
}

const MODE_LABEL_KEY: Record<Mode, string> = {
  view: "settings.remote.modeView",
  chat: "settings.remote.modeChat",
  full: "settings.remote.modeFull",
};

export default function RemoteDeviceSection({ api }: { api: LoopsoarAPI }) {
  const tr = useT();
  const [status, setStatus] = useState<DeviceStatus | null>(null);
  /** 开机自启读的是偏好而不是 device:status（它不属于设备域），所以单独存一份。 */
  const [prefsLaunch, setPrefsLaunch] = useState(false);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    const next = (await api.device.status()) as unknown as DeviceStatus;
    setStatus(next);
  }, [api]);

  useEffect(() => {
    void refresh();
    void (async () => {
      try {
        const loaded = await api.settings.getPreferences();
        setPrefsLaunch(loaded.preferences.launchAtLogin === true);
      } catch {
        // 读不到偏好就保持关闭显示：只影响展示，不影响远程能力。
      }
    })();
    // 10 秒轮询：远程侧可能在别处申请升档，这一页要能自己冒出批准码。
    const timer = window.setInterval(() => void refresh(), 10_000);
    return () => window.clearInterval(timer);
  }, [refresh]);

  const run = useCallback(
    async (fn: () => Promise<unknown>) => {
      setBusy(true);
      try {
        await fn();
        await refresh();
        setNote(null);
      } catch (err) {
        setNote(err instanceof Error ? err.message : String(err));
      } finally {
        setBusy(false);
      }
    },
    [refresh],
  );

  const mode: Mode = status?.mode ?? "view";

  return (
    <div>
      <Head t={tr("settings.remote.title")} h={tr("settings.remote.hint")} />

      <div style={S.field}>
        <div style={S.fieldLabel}>
          <span>{tr("settings.remote.mode")}</span>
          <span style={S.fieldHint}>{tr("settings.remote.modeHint")}</span>
        </div>
        <div style={S.fieldCtl}>
          <span style={{ ...BADGE.neutral, ...MODE_TINT[mode], marginRight: 10 }}>{status ? status.label : mode}</span>
          {/* 圆角与边框在容器上（S.seg），按钮只负责内部填充——直接铺按钮会变成方角。 */}
          <span style={S.seg}>
            {(["view", "chat", "full"] as Mode[]).map((m) => (
              <button
                key={m}
                type="button"
                className={"settings-seg" + (mode === m ? " is-active" : "")}
                style={{ ...S.segItem, ...(mode === m ? S.segOn : {}) }}
                disabled={busy || mode === m}
                onClick={() => void run(() => api.device.request({ mode: m }))}
              >
                {tr(MODE_LABEL_KEY[m])}
              </button>
            ))}
          </span>
        </div>
      </div>

      <div style={S.field}>
        <div style={S.fieldLabel}>
          <span>{tr("settings.remote.pending")}</span>
          <span style={S.fieldHint}>{tr("settings.remote.pendingHint")}</span>
        </div>
        <div style={S.fieldCtl}>
          {status?.pending ? (
            <>
              <code style={{ fontSize: 20, letterSpacing: 4, color: BRAND.linen, marginRight: 12 }}>
                {status.pendingCode ?? "······"}
              </code>
              <span style={{ ...S.fieldHint, marginRight: 10 }}>
                {(status.pending.requester ?? "?") + " · " + stamp(status.pending.expiresAt)}
              </span>
              <Btn
                label={tr("settings.remote.approve")}
                primary
                disabled={busy}
                onClick={() => void run(() => api.device.approve({ code: String(status.pendingCode ?? "") }))}
              />
              <span style={{ marginRight: 8 }} />
              <Btn label={tr("settings.remote.deny")} disabled={busy} onClick={() => void run(() => api.device.deny())} />
            </>
          ) : (
            <span style={S.fieldHint}>{tr("settings.remote.pendingNone")}</span>
          )}
        </div>
      </div>

      <div style={S.field}>
        <div style={S.fieldLabel}>
          <span>{tr("settings.remote.pairing")}</span>
          <span style={S.fieldHint}>{tr("settings.remote.pairingHint")}</span>
        </div>
        <div style={S.fieldCtl}>
          {status?.pairing ? (
            <>
              <code style={{ fontSize: 20, letterSpacing: 4, color: BRAND.linen, marginRight: 12 }}>{status.pairing.code}</code>
              <span style={{ ...S.fieldHint, marginRight: 10 }}>{stamp(status.pairing.expiresAt)}</span>
              <Btn label={tr("settings.remote.cancelPairing")} disabled={busy} onClick={() => void run(() => api.device.cancelPairing())} />
            </>
          ) : (
            <Btn label={tr("settings.remote.openPairing")} disabled={busy} onClick={() => void run(() => api.device.openPairing())} />
          )}
        </div>
      </div>

      <div style={S.field}>
        <div style={S.fieldLabel}>
          <span>{tr("settings.remote.devices")}</span>
          <span style={S.fieldHint}>{tr("settings.remote.devicesHint")}</span>
        </div>
        <div style={S.fieldCtl}>
          {status && status.devices.length > 0 ? (
            <div>
              {status.devices.map((d) => (
                <div key={d.id} style={{ fontSize: 12, lineHeight: 1.9, opacity: d.revokedAt ? 0.45 : 1 }}>
                  <span style={{ marginRight: 8 }}>{d.label}</span>
                  <span style={{ opacity: 0.6, marginRight: 8 }}>{stamp(d.lastSeenAt)}</span>
                  {d.revokedAt ? (
                    <span style={{ opacity: 0.6 }}>{tr("settings.remote.revoked")}</span>
                  ) : (
                    <Btn label={tr("settings.remote.revoke")} small disabled={busy} onClick={() => void run(() => api.device.revoke({ id: d.id }))} />
                  )}
                </div>
              ))}
            </div>
          ) : (
            <span style={S.fieldHint}>{tr("settings.remote.devicesEmpty")}</span>
          )}
        </div>
      </div>

      {/* 远程网关：把本机能力放到网络面上的那一扇门（默认关，只监听回环） */}
      <div style={S.field}>
        <div style={S.fieldLabel}>
          <span>{tr("settings.remote.gateway")}</span>
          <span style={S.fieldHint}>{tr("settings.remote.gatewayHint")}</span>
        </div>
        <div style={{ ...S.fieldCtl, display: "flex", alignItems: "center", justifyContent: "flex-end", gap: 10 }}>
          <span style={{ ...S.fieldHint, minWidth: 200, textAlign: "right" }}>
            {status?.gateway?.running
              ? tr("settings.remote.gatewayRunning") + " " + (status.gateway.url ?? "")
              : tr("settings.remote.gatewayStopped")}
          </span>
          <Toggle
            v={status?.gateway?.enabled === true}
            title={tr("settings.remote.gatewayEnable")}
            on={(on) =>
              void run(async () => {
                // getPreferences 返回的是信封（含 defaults/locations），真正要写回去的是 .preferences
                const loaded = await api.settings.getPreferences();
                await api.settings.setPreferences({ ...loaded.preferences, gatewayEnabled: on });
              })
            }
          />
          <input
            type="number"
            min={1024}
            max={65535}
            value={status?.gateway?.port ?? 8471}
            disabled={busy}
            onChange={(event) => {
              const port = Number(event.target.value);
              if (!Number.isInteger(port) || port < 1024 || port > 65535) return;
              void run(async () => {
                const loaded = await api.settings.getPreferences();
                await api.settings.setPreferences({ ...loaded.preferences, gatewayPort: port });
              });
            }}
            style={{ ...S.input, width: 84, maxWidth: 84 }}
          />
          {status?.gateway?.lastError ? (
            <span style={{ ...S.fieldHint, marginLeft: 10, color: "#f3a6a6" }}>{status.gateway.lastError}</span>
          ) : null}
        </div>
      </div>

      {/* 执行面：与「能看见」分开授权的第二个开关（默认关） */}
      <div style={S.field}>
        <div style={S.fieldLabel}>
          <span>{tr("settings.remote.gatewayExec")}</span>
          <span style={S.fieldHint}>{tr("settings.remote.gatewayExecHint")}</span>
        </div>
        <div style={{ ...S.fieldCtl, display: "flex", alignItems: "center", justifyContent: "flex-end", gap: 10 }}>
          <span style={{ ...S.fieldHint, minWidth: 200, textAlign: "right" }}>
            {status?.gateway?.execEnabled ? tr("settings.remote.gatewayExecOn") : tr("settings.remote.gatewayExecOff")}
          </span>
          <Toggle
            v={status?.gateway?.execEnabled === true}
            title={tr("settings.remote.gatewayExecEnable")}
            on={(on) =>
              void run(async () => {
                const loaded = await api.settings.getPreferences();
                await api.settings.setPreferences({ ...loaded.preferences, gatewayExecEnabled: on });
              })
            }
          />
        </div>
      </div>

      {/* 常驻：网关的可用性跟着进程走，所以「开机自启」是它能不能一直在线的前提 */}
      <div style={S.field}>
        <div style={S.fieldLabel}>
          <span>{tr("settings.remote.launchAtLogin")}</span>
          <span style={S.fieldHint}>{tr("settings.remote.launchAtLoginHint")}</span>
        </div>
        <div style={{ ...S.fieldCtl, display: "flex", alignItems: "center", justifyContent: "flex-end", gap: 10 }}>
          <span style={{ ...S.fieldHint, minWidth: 200, textAlign: "right" }}>
            {prefsLaunch ? tr("settings.remote.launchAtLoginOn") : tr("settings.remote.launchAtLoginOff")}
          </span>
          <Toggle
            v={prefsLaunch}
            title={tr("settings.remote.launchAtLogin")}
            on={(on) =>
              void run(async () => {
                const loaded = await api.settings.getPreferences();
                await api.settings.setPreferences({ ...loaded.preferences, launchAtLogin: on });
                setPrefsLaunch(on);
              })
            }
          />
        </div>
      </div>

      <div style={S.field}>
        <div style={S.fieldLabel}>
          <span>{tr("settings.remote.lockout")}</span>
          <span style={S.fieldHint}>{tr("settings.remote.lockoutHint")}</span>
        </div>
        <div style={S.fieldCtl}>
          <span style={{ ...S.fieldHint, marginRight: 10 }}>
            {status ? (status.lockout.locked ? tr("settings.remote.locked") : tr("settings.remote.unlocked")) : "—"}
            {status ? " · " + status.lockout.failures + "/" + status.lockout.maxFailures : ""}
          </span>
          <Btn label={tr("settings.remote.unlock")} disabled={busy || !status?.lockout.locked} onClick={() => void run(() => api.device.unlock())} />
        </div>
      </div>

      <div style={{ ...S.fieldHint, marginTop: 8 }}>
        {tr("settings.remote.dir")}: {status?.dir ?? "—"}
      </div>
      {note ? <div style={{ marginTop: 8, fontSize: 12, color: "#f3a6a6" }}>{note}</div> : null}
    </div>
  );
}
