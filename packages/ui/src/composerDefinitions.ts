import type * as React from "react";
import { PERMISSION_MODE_META } from "loopsoar-contracts/schemas";
import type { AgentSummary, PermissionsState, ProviderStatus, WorkspaceRecord } from "./types.js";
import type { ModelGroup } from "./modelGroups.js";
import {
  attachedTriggerCornerClasses,
  type AttachedGeometry,
} from "./attachedGeometry.js";
import { getLanguage, t } from "./i18n.js";

export interface ComposerProps {
  value: string;
  onChange: (value: string) => void;
  onSend: (text?: string) => void;
  onStop: () => void;
  busy: boolean;
  browserActive?: boolean;
  canSend: boolean;
  mode: "build" | "plan";
  onToggleMode: () => void;
  compactUi: boolean;
  squeezeRatio: number;
  boxRef: React.RefObject<HTMLDivElement | null>;
  measureRef: React.RefObject<HTMLDivElement | null>;
  provider: ProviderStatus | null;
  permSummary: PermissionsState | null;
  onPermissionChange: (next: PermissionsState) => void;
  onOpenSettings: (section?: string) => void;
  modelMenuOpen: boolean;
  onOpenModelMenu: () => void;
  onCloseModelMenu: () => void;
  modelGroups: ModelGroup[] | null;
  onChooseModel: (modelId: string, providerId: string) => void;
  agents?: AgentSummary[];
  onChooseAgent?: (agentId: string) => void;
  onChooseAgentModel?: (agentId: string, modelId: string) => void;
  onCliConnected?: () => void;
  effortOptions: string[];
  reasoningEffort: string;
  onReasoningEffortChange: (value: string) => void;
  effortLabel: (value: string) => string;
  effortStatus?: "loading" | "ready" | "unsupported" | "error";
  effortError?: string;
  retryEffort?: () => void;
  permissionLabel: (state: PermissionsState) => string;
  onPickAttachment: () => void;
  quoteInsert?: { id: number; text: string; role?: "user" | "assistant" } | null;
  browserControl: boolean;
  onToggleBrowserControl: () => void;
  onCommand?: (command: string) => void;
  onExtensionCommand?: (prompt: string) => void;
  onNotice?: (text: string) => void;
  workspaces?: WorkspaceRecord[];
  activeWorkspaceId?: string | null;
  onSelectWorkspace?: (workspaceId: string) => void;
  onAddWorkspace?: () => void;
}

export function attachmentExt(name: string): string {
  const dot = name.lastIndexOf(".");
  const ext = dot > 0 && dot < name.length - 1 ? name.slice(dot + 1).toUpperCase() : "FILE";
  return ext.slice(0, 4);
}

export function attachedTriggerClass(open: boolean, geometry: AttachedGeometry | undefined): string {
  return [
    "connected-model-trigger",
    open ? "is-open" : "",
    open && geometry?.placement.startsWith("bottom") ? "is-below" : "",
    open && geometry?.placement.startsWith("top") ? "is-above" : "",
    open ? attachedTriggerCornerClasses(geometry) : "",
  ]
    .filter(Boolean)
    .join(" ");
}

export const PERMISSION_MODES_UI = PERMISSION_MODE_META.map((item) => ({
  mode: item.mode,
  labelKey: `composer.permMode.${item.mode}.label`,
  descKey: `composer.permMode.${item.mode}.desc`,
})) as Array<{
  mode: (typeof PERMISSION_MODE_META)[number]["mode"];
  labelKey: string;
  descKey: string;
}>;

export interface SlashCommand {
  cmd: string;
  descKey?: string;
  description?: string;
  prompt?: string;
  extensionId?: string;
}

export const SLASH_COMMANDS: SlashCommand[] = [
  { cmd: "/new", descKey: "composer.command.new.desc" },
  { cmd: "/clear", descKey: "composer.command.clear.desc" },
  { cmd: "/stop", descKey: "composer.command.stop.desc" },
  { cmd: "/settings", descKey: "composer.command.settings.desc" },
  { cmd: "/compact", descKey: "composer.command.compact.desc" },
  { cmd: "/help", descKey: "composer.command.help.desc" },
];

export function readFileAsBase64(file: File): Promise<string> {
  const readFailed = (): Error => new Error(t(getLanguage(), "composer.imageReadFailed"));
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = typeof reader.result === "string" ? reader.result : "";
      const comma = result.indexOf(",");
      if (comma < 0) {
        reject(readFailed());
        return;
      }
      resolve(result.slice(comma + 1));
    };
    reader.onerror = () => reject(reader.error ?? readFailed());
    reader.readAsDataURL(file);
  });
}
