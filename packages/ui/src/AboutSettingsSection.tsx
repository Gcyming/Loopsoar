/**
 * 设置 · 关于（从 Settings.tsx 抽出）。
 *
 * 为什么单独成文件：Settings.tsx 有行数天花板守卫（只降不升），
 * 而「关于」是最独立的一块（纯展示 + 一个向导入口），抽走不牵动任何表单状态。
 */
import * as React from "react";
import { S, Head, Kv, SaveBtn } from "./settingsUi.js";
import { useT } from "./i18n.js";
import BrandWordmark from "./BrandWordmark.js";
import AboutToolsSection from "./AboutToolsSection.js";
import type { AboutInfo, LoopsoarAPI } from "./types.js";

export interface AboutSettingsSectionProps {
  api: LoopsoarAPI;
  about: AboutInfo;
  onClose: () => void;
  onOpenOnboarding?: () => void;
}

export default function AboutSettingsSection({ api, about, onClose, onOpenOnboarding }: AboutSettingsSectionProps): React.ReactElement {
  const tr = useT();
  return (
    <div>
      <Head t={tr("settings.about.head")} h={tr("settings.about.headHint")} />
      <div style={S.about}>
        <img src="./logo.png" alt="Loopsoar" width={56} height={56} style={{ borderRadius: 10 }} />
        <div>
          <BrandWordmark size={18} weight={800} />
          <div style={S.tag}>{tr("settings.about.version", { version: about.version })}</div>
        </div>
      </div>
      <div style={S.kv}>
        <Kv k={tr("settings.about.appId")} v={about.appId} />
        <Kv k={tr("settings.about.protocol")} v={about.protocol} />
        <Kv k="Electron" v={about.electron} />
        <Kv k="Node" v={about.node} />
        <Kv k={tr("settings.about.brand")} v={about.brandAssetSource} />
      </div>
      <div style={S.note}>{tr("settings.about.note")}</div>
      {onOpenOnboarding ? (
        <div style={S.box}>
          <div style={S.boxTitle}>{tr("settings.about.onboarding")}</div>
          <div style={S.note}>{tr("settings.about.onboardingHint")}</div>
          {/* 先关设置再开向导：向导 z-index 低于设置（从向导跳设置时要能被设置盖住） */}
          <SaveBtn onClick={() => { onClose(); onOpenOnboarding(); }} label={tr("settings.about.onboarding")} />
        </div>
      ) : null}
      <AboutToolsSection api={api} version={about.version} />
    </div>
  );
}
