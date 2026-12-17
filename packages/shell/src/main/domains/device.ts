/**
 * 通道 device 域的壳层实现：远程设备访问的设置面（IPC）。
 *
 * 分工：
 *   · 远程侧能做的（请求升档 / 看档位）→ 走未来的 gateway，不在这里；
 *   · 本机能做的（批准 / 拒绝 / 强制降档 / 生成配对码 / 吊销设备 / 解锁）→ 就是这一域。
 * 把两者混在一个域里迟早会把「批准」暴露成网络端点，所以这里只实现本机动作。
 *
 * 批准码的可见性：设置页要显示它（本机能看见），但它只经 IPC 到渲染层，
 * 绝不出现在任何远程响应里——device:status 返回的是 status()，而 status() 不含 code。
 */
import { handleTrusted, type TrustedIpcDeps } from "../trustedIpc.js";
import { getDeviceAccess } from "../deviceAccess.js";
import { remoteGatewayStatus } from "../remoteGateway.js";
import type { AccessMode } from "loopsoar-core/device";

export type DeviceDomainDeps = TrustedIpcDeps & {
  /** 数据根目录；域内部取进程级单例（与未来的 gateway 共用同一份档位状态）。 */
  dataDir: string;
};

export function registerDeviceDomain(deps: DeviceDomainDeps): void {
  const access = getDeviceAccess(deps.dataDir);

  /** 设置页一次拿全（档位 + 本机配对码 + 设备 + 锁定），少一次往返。 */
  handleTrusted(deps, "device:status", () => {
    const pairing = access.registry.currentPairingCode();
    return {
      ...access.mode.status(),
      /** 本机可见的批准码（远程侧没有这条通道）。 */
      pendingCode: access.mode.pendingCode(),
      pairing: pairing ? { code: pairing.code, expiresAt: pairing.expiresAt } : null,
      devices: access.registry.list(),
      lockout: access.lockout.status(),
      // 远程网关（对外入口）的实时状态：未启用时 enabled=false，页面据此显示开关。
      gateway: remoteGatewayStatus(),
      dir: access.dir,
    };
  });

  handleTrusted(deps, "device:request", (payload) => {
    const p = payload as { mode: AccessMode };
    const out = access.mode.request(p.mode, "desktop");
    return { ...out, status: access.mode.status() };
  });

  handleTrusted(deps, "device:approve", (payload) => {
    const p = payload as { code: string };
    const out = access.mode.approve(p.code);
    return { ...out, status: access.mode.status() };
  });

  handleTrusted(deps, "device:deny", () => {
    access.mode.deny();
    return { ok: true, status: access.mode.status() };
  });

  handleTrusted(deps, "device:force", (payload) => {
    const p = payload as { mode: AccessMode };
    const out = access.mode.force(p.mode);
    return { ...out, status: access.mode.status() };
  });

  handleTrusted(deps, "device:openPairing", () => {
    const pairing = access.registry.openPairing();
    return { ok: true, pairing, devices: access.registry.list() };
  });

  handleTrusted(deps, "device:cancelPairing", () => {
    access.registry.cancelPairing();
    return { ok: true, pairing: null };
  });

  handleTrusted(deps, "device:list", () => ({ devices: access.registry.list() }));

  handleTrusted(deps, "device:revoke", (payload) => {
    const p = payload as { id: string };
    const out = access.registry.revoke(p.id);
    return { ...out, pairing: access.registry.currentPairingCode() };
  });

  handleTrusted(deps, "device:lockout", () => ({ lockout: access.lockout.status() }));

  handleTrusted(deps, "device:unlock", () => ({ ok: true, lockout: access.lockout.unlock() }));
}
