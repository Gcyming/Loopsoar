/**
 * 推理强度写入器（从 App 抽出，遵守组合根体量守卫）。
 * 搜索输入区（Composer）与 Vibecoding 控制条共用同一份 App 状态与偏好持久化。
 */
import { useCallback } from "react";
import type { LoopsoarAPI, Preferences } from "./types.js";

export interface ReasoningEffortSetterOptions {
  api: LoopsoarAPI | null;
  preferences: Preferences | null;
  setPreferences: React.Dispatch<React.SetStateAction<Preferences | null>>;
  setReasoningEffort: (value: string) => void;
}

export function useReasoningEffortSetter(options: ReasoningEffortSetterOptions): (value: string) => void {
  const { api, preferences, setPreferences, setReasoningEffort } = options;
  return useCallback(
    (value: string): void => {
      setReasoningEffort(value);
      if (!api || !preferences) return;
      const next = { ...preferences, reasoningEffort: value };
      setPreferences(next);
      void api.settings
        .setPreferences(next)
        .then((r) => setPreferences(r.preferences))
        .catch(() => undefined);
    },
    [api, preferences, setPreferences, setReasoningEffort],
  );
}
