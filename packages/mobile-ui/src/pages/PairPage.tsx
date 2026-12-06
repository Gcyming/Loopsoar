/**
 * 配对页：6 位码输入 → token 落库 → 进主界面。
 */
import { useState } from "react";
import { normalizePairCode, pairingErrorMessage } from "../state/pairing.js";
import type { PairingState } from "../state/pairing.js";

export interface PairPageProps {
  state: PairingState;
  onSubmit: (code: string) => Promise<void>;
}

export function PairPage({ state, onSubmit }: PairPageProps) {
  const [code, setCode] = useState("");
  const normalized = normalizePairCode(code);
  const submitting = state.phase === "pairing";
  return (
    <main className="pair-page">
      <div className="pair-card">
        <img className="pair-logo" src="/icon-192.png" alt="Loopsoar" />
        <h1 className="pair-title">Loopsoar</h1>
        <p className="pair-hint">
          在桌面端「移动配对」中查看 6 位配对码，输入后与这台手机绑定。
        </p>
        <input
          className="pair-input"
          type="text"
          inputMode="numeric"
          autoComplete="one-time-code"
          placeholder="000000"
          value={code}
          maxLength={8}
          onChange={(event) => setCode(event.target.value)}
        />
        <button
          type="button"
          className="pair-submit"
          disabled={!normalized || submitting}
          onClick={() => normalized && void onSubmit(normalized)}
        >
          {submitting ? "配对中…" : "配对"}
        </button>
        {state.error ? <div className="pair-error">{state.error || pairingErrorMessage(state.error)}</div> : null}
      </div>
    </main>
  );
}
