/**
 * 宿主健康状态：GET /api/health（顶部模型 chip + 设置页「关于」）。
 * hello 帧携带的 llm 会即时并入，避免 WS 先连上时 chip 还是空的。
 */
import { useCallback, useEffect, useRef, useState } from "react";
import type { SettingsApi } from "../api/settingsApi.js";
import type { HealthInfo, MobileLlmInfo } from "../api/types.js";

export interface UseHealthOptions {
  api: SettingsApi | null;
  enabled: boolean;
}

export interface HealthHandle {
  health: HealthInfo | null;
  loading: boolean;
  error: string | null;
  refresh: () => Promise<void>;
  /** hello 帧 llm → 并入（未取到 health 时也能显示模型名）。 */
  noteLlm: (llm: MobileLlmInfo) => void;
}

export function useHealth(options: UseHealthOptions): HealthHandle {
  const { api, enabled } = options;
  const [health, setHealth] = useState<HealthInfo | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const apiRef = useRef(api);
  apiRef.current = api;

  const refresh = useCallback(async () => {
    const current = apiRef.current;
    if (!current) return;
    setLoading(true);
    try {
      const next = await current.health();
      setHealth(next);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : "健康检查失败");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!enabled || !api) return;
    void refresh();
  }, [enabled, api, refresh]);

  const noteLlm = useCallback((llm: MobileLlmInfo) => {
    setHealth((prev) =>
      prev ? { ...prev, llm } : { ok: true, llm },
    );
  }, []);

  return { health, loading, error, refresh, noteLlm };
}
