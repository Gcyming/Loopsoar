/**
 * 浏览器页 preload 的「应用商店安装扩展」通道（从组合根 index.ts 拆出）：
 * 不进入受信 IPC 契约（发送者不是 loopsoar://），先校验发送者必须是本应用的浏览器标签页，
 * 再走 BrowserExtensionHost（含 Chrome/Edge 商店下载）。
 *
 * 本模块不直接 import electron：ipcMain 由组合根注入，便于分层守卫与单测。
 */

export interface BrowserExtensionStoreInstaller {
  installFromStore(extensionId: string): Promise<{ id: string; name: string; version: string }>;
}

/** ipcMain 的最小结构（只用到 handle）。 */
export interface IpcInvokeRegistrar {
  handle(channel: string, listener: (event: { sender: { id: number } }, ...args: unknown[]) => unknown): void;
}

export function registerBrowserExtensionStoreIpc(deps: {
  ipc: IpcInvokeRegistrar;
  hasWebContents(webContentsId: number): boolean;
  installer: BrowserExtensionStoreInstaller;
}): void {
  deps.ipc.handle("loopsoar-browser:install-extension", async (event, payload) => {
    if (!deps.hasWebContents(event.sender.id)) {
      return { ok: false, error: "来源不是 Loopsoar 浏览器标签页" };
    }
    const raw = (payload ?? {}) as { id?: unknown };
    const id = typeof raw.id === "string" ? raw.id.trim() : "";
    if (!/^[a-p]{32}$/.test(id)) return { ok: false, error: "扩展 ID 非法" };
    try {
      const extension = await deps.installer.installFromStore(id);
      return { ok: true, id: extension.id, name: extension.name, version: extension.version };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  });
}
