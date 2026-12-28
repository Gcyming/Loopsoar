/**
 * 凭据 IPC 装配（从组合根 index.ts 拆出，保持组合根行数预算）：
 * 系统安全存储（Electron safeStorage：Windows DPAPI / macOS Keychain）注入 CredentialStore，
 * 再注册浏览器标签页的凭据通道与审计旁路。各通道的来源校验/加密细节见 credentialStore.ts。
 *
 * 本模块不直接 import electron：ipcMain 与 safeStorage 由组合根注入，便于单测与分层守卫。
 */
import path from "node:path";
import {
  CredentialStore,
  PendingSubmissions,
  registerCredentialIpc,
  type CredentialIpcDeps,
} from "./credentialStore.js";
import { registerCredentialVaultIpc } from "./credentialVaultIpc.js";
import type { TrustedIpcDeps } from "./trustedIpc.js";

export interface CredentialAuditLog {
  append(entry: { channel: string; sender: string; status: string; reason?: string }): void;
}

/** 系统安全存储（Electron safeStorage）的最小结构。 */
export interface CredentialSafeStorage {
  isEncryptionAvailable(): boolean;
  encryptString(plain: string): Buffer;
  decryptString(cipher: Buffer): string;
}

export interface InstallCredentialIpcDeps {
  dataDir: string;
  hasWebContents(id: number): boolean;
  auditLog: CredentialAuditLog | null;
  /** 由组合根注入真实 ipcMain（测试注入假对象）。 */
  ipc: CredentialIpcDeps["ipc"];
  safeStorage: CredentialSafeStorage;
  onOpenManager?: () => void;
}

export function installCredentialIpc(deps: InstallCredentialIpcDeps): { store: CredentialStore } {
  const credentialStore = new CredentialStore(path.join(deps.dataDir, "browser-credentials.json"), {
    available: deps.safeStorage.isEncryptionAvailable(),
    encrypt: (plain) => deps.safeStorage.encryptString(plain),
    decrypt: (cipher) => deps.safeStorage.decryptString(cipher),
  });
  registerCredentialIpc({
    ipc: deps.ipc,
    hasWebContents: deps.hasWebContents,
    store: credentialStore,
    pending: new PendingSubmissions(),
    ...(deps.onOpenManager ? { onOpenManager: deps.onOpenManager } : {}),
    onAudit: (action, detail) => {
      deps.auditLog?.append({
        channel: `credential:${action}`,
        sender: detail.origin,
        status: detail.ok ? "ok" : "rejected",
        ...(detail.detail ? { reason: detail.detail } : {}),
      });
    },
  });
  return { store: credentialStore };
}

/** 同时装配浏览器页凭据通道与应用内密码库管理通道，组合根只调用一次。 */
export function installCredentialRuntime(
  deps: InstallCredentialIpcDeps,
  trusted: TrustedIpcDeps,
): { store: CredentialStore } {
  const vault = installCredentialIpc(deps);
  registerCredentialVaultIpc(trusted, vault.store);
  return vault;
}
