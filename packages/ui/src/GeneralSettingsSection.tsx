/**
 * 设置 · 通用。
 *
 * 字段按用户要做的事分组，而不是按实现顺序平铺：界面、浏览器与启动、通知、
 * Agent 循环、内容与记忆。分组让长页有明确停靠点，也避免不同主题的开关互相干扰。
 */
import * as React from "react";
import { setLanguage, useT } from "./i18n.js";
import { Field, Head, In, Seg, SettingsGroup, Toggle } from "./settingsUi.js";
import {
  CompressionThresholdField,
  ContentInputSettingsFields,
  NotificationSettingsFields,
} from "./SettingsGeneralExtras.js";
import type { Preferences } from "./types.js";

export default function GeneralSettingsSection({
  prefs,
  onChange,
}: {
  prefs: Preferences;
  onChange: (next: Preferences) => void;
}): React.JSX.Element {
  const tr = useT();

  return (
    <div>
      <Head t={tr("settings.general.head")} h={tr("settings.general.headHint")} />

      <SettingsGroup title={tr("settings.general.group.interface")}>
        <Field anchor="language" l={tr("settings.general.language")}>
          <Seg
            v={prefs.language}
            opts={[
              ["zh-CN", tr("settings.lang.zh")],
              ["en-US", tr("settings.lang.en")],
            ]}
            on={(x) => {
              onChange({ ...prefs, language: x as Preferences["language"] });
              setLanguage(x);
            }}
          />
        </Field>
        <Field anchor="animations" l={tr("settings.general.animations")} h={tr("settings.general.animationsHint")}>
          <Seg
            v={prefs.animations}
            opts={[
              ["full", tr("settings.seg.full")],
              ["reduced", tr("settings.seg.reduced")],
              ["off", tr("settings.seg.off")],
            ]}
            on={(x) => onChange({ ...prefs, animations: x as Preferences["animations"] })}
          />
        </Field>
      </SettingsGroup>

      <SettingsGroup title={tr("settings.general.group.browser")}>
        <Field
          anchor="browserOpenLayout"
          l={tr("settings.general.browserOpenLayout")}
          h={tr("settings.general.browserOpenLayoutHint")}
        >
          <Seg
            v={prefs.browserOpenLayout ?? "docked"}
            opts={[
              ["docked", tr("settings.general.browserOpenLayout.docked")],
              ["agentWindow", tr("settings.general.browserOpenLayout.agentWindow")],
              ["keep", tr("settings.general.browserOpenLayout.keep")],
            ]}
            on={(x) => onChange({ ...prefs, browserOpenLayout: x as Preferences["browserOpenLayout"] })}
          />
        </Field>
        <Field anchor="adBlock" l={tr("settings.general.adBlock")} h={tr("settings.general.adBlockHint")}>
          <Toggle v={prefs.adBlockEnabled ?? true} on={(x) => onChange({ ...prefs, adBlockEnabled: x })} />
        </Field>
        <Field anchor="restoreSession" l={tr("settings.general.restoreSession")}>
          <Toggle v={prefs.restoreSession} on={(x) => onChange({ ...prefs, restoreSession: x })} />
        </Field>
        <Field anchor="launchAtLogin" l={tr("settings.general.launchAtLogin")} h={tr("settings.general.launchAtLoginHint")}>
          <Toggle v={prefs.launchAtLogin === true} on={(x) => onChange({ ...prefs, launchAtLogin: x })} />
        </Field>
        <Field anchor="closeBehavior" l={tr("settings.general.closeBehavior")} h={tr("settings.general.closeBehaviorHint")}>
          <Seg
            v={prefs.closeBehavior ?? "tray"}
            opts={[
              ["tray", tr("settings.general.closeTray")],
              ["quit", tr("settings.general.closeQuit")],
            ]}
            on={(x) => onChange({ ...prefs, closeBehavior: x as "quit" | "tray" })}
          />
        </Field>
      </SettingsGroup>

      <SettingsGroup title={tr("settings.general.group.notifications")}>
        <NotificationSettingsFields prefs={prefs} onChange={onChange} />
      </SettingsGroup>

      <SettingsGroup title={tr("settings.general.group.loop")}>
        <Field anchor="maxRounds" l={tr("settings.general.maxRounds")} h={tr("settings.general.maxRoundsHint")}>
          <In
            v={String(prefs.agentMaxRounds ?? 80)}
            ph="40"
            on={(x) => onChange({ ...prefs, agentMaxRounds: Math.max(1, Math.min(500, Number(x) || 80)) })}
          />
        </Field>
        <Field l={tr("settings.general.maxToolCalls")} h={tr("settings.general.maxToolCallsHint")}>
          <In
            v={String(prefs.agentMaxToolCalls ?? 400)}
            ph="400"
            on={(x) => onChange({ ...prefs, agentMaxToolCalls: Math.max(1, Math.min(2000, Number(x) || 400)) })}
          />
        </Field>
        <Field l={tr("settings.general.repeatWarn")} h={tr("settings.general.repeatWarnHint")}>
          <In
            v={String(prefs.agentRepeatToolWarn ?? 5)}
            ph="5"
            on={(x) => onChange({ ...prefs, agentRepeatToolWarn: Math.max(2, Math.min(50, Number(x) || 5)) })}
          />
        </Field>
        <Field l={tr("settings.general.repeatStop")} h={tr("settings.general.repeatStopHint")}>
          <In
            v={String(prefs.agentRepeatToolStop ?? 30)}
            ph="30"
            on={(x) => onChange({ ...prefs, agentRepeatToolStop: Math.max(3, Math.min(200, Number(x) || 30)) })}
          />
        </Field>
        <CompressionThresholdField prefs={prefs} onChange={onChange} />
      </SettingsGroup>

      <SettingsGroup title={tr("settings.general.group.memory")}>
        <ContentInputSettingsFields prefs={prefs} onChange={onChange} />
        <Field l={tr("settings.general.memoryAuto")} h={tr("settings.general.memoryAutoHint")}>
          <Toggle v={prefs.memoryAutoCapture} on={(x) => onChange({ ...prefs, memoryAutoCapture: x })} />
        </Field>
        <Field l={tr("settings.general.memoryBackend")} h={tr("settings.general.memoryBackendHint")}>
          <Seg
            v={prefs.memoryVectorBackend ?? "flat"}
            opts={[["flat", "Flat"], ["sqlite-vec", "SQLite-vec"]]}
            on={(x) => onChange({ ...prefs, memoryVectorBackend: x as "flat" | "sqlite-vec" })}
          />
        </Field>
        <Field l={tr("settings.general.skillAuto")} h={tr("settings.general.skillAutoHint")}>
          <Toggle v={prefs.skillAutoCandidate ?? false} on={(x) => onChange({ ...prefs, skillAutoCandidate: x })} />
        </Field>
      </SettingsGroup>

      <div className="settings-page-footnote">{tr("settings.general.note")}</div>
    </div>
  );
}
