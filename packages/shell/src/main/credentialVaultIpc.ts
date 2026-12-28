/**
 * 密码库管理：只注册到应用的可信 IPC（loopsoar:// 主窗口）。
 * 即使普通网页知道通道名，也不能越过 handleTrusted 的 frame 来源校验。
 * 与 credentialStore 的网页同源通道不同，这些接口永不返回密码/密文。
 */
import { handleTrusted, type TrustedIpcDeps } from "./trustedIpc.js";
import { CredentialError, type CredentialStore, type VaultCredentialSummary } from "./credentialStore.js";

export function registerCredentialVaultIpc(deps: TrustedIpcDeps, store: CredentialStore): void {
  const fail = (err: unknown): { ok: false; error: string } => ({
    ok: false,
    error: err instanceof CredentialError || err instanceof Error ? err.message : String(err),
  });

  handleTrusted(deps, "passwords:list", () => ({
    ok: true,
    available: store.available(),
    entries: store.listAll(),
  }));

  handleTrusted(deps, "passwords:update", (payload) => {
    const input = payload as { id: string; username?: string; password?: string };
    try {
      const entry = store.updateById(input.id, {
        ...(input.username !== undefined ? { username: input.username } : {}),
        ...(input.password !== undefined ? { password: input.password } : {}),
      });
      return { ok: true as const, entry };
    } catch (err) {
      return fail(err);
    }
  });

  handleTrusted(deps, "passwords:remove", (payload) => {
    try {
      const { id } = payload as { id: string };
      return { ok: true as const, removed: store.removeById(id) };
    } catch (err) {
      return fail(err);
    }
  });
}

export type { VaultCredentialSummary };
