/**
 * 移动端宿主的设备档位接口（/api/device/*）。
 *
 * 回答三件事：现在什么档、我要升档、本机批准或拒绝。
 *
 * 批准码的可见性靠「分区」而不是「角色」：请求方只能拿到 status()（只有时间摘要），
 * 批准码留在 mode-pending.json，只由本机的命令行/设置页读取。
 * 理由与桌面端相同——能坐在机器前的人才能批准；任何网络端点都能被同一台机器上的进程调用，
 * 把它做成 /api/device/approve 的「自动批准」就等于没有批准。
 *
 * 路由必须写成字面 pathname === "…"：tests/mobile-host/routeAlignment.spec.ts 会扫源码字符串核对，
 * 写成变量拼路径会让守卫失明。
 */
import type { ServerResponse } from "node:http";
import type { AccessMode } from "loopsoar-core/device";
import type { MobileDeviceAccess } from "./deviceAccess.js";

export interface DeviceRouteDeps {
  pathname: string;
  method: string;
  readBody: () => Promise<Record<string, unknown>>;
  sendJson: (res: ServerResponse, status: number, body: unknown) => void;
  res: ServerResponse;
  access: MobileDeviceAccess;
}

export async function handleDeviceRoutes(deps: DeviceRouteDeps): Promise<boolean> {
  const { pathname, method, readBody, sendJson, res, access } = deps;

  if (pathname === "/api/device/status") {
    if (method !== "GET") {
      sendJson(res, 405, { error: "方法不允许" });
      return true;
    }
    // status() 本身不含批准码；这里也不额外补——远程侧永远看不到。
    sendJson(res, 200, {
      ...access.mode.status(),
      lockout: access.lockout.status(),
      devices: access.registry.list(),
    });
    return true;
  }

  if (pathname === "/api/device/request") {
    if (method !== "POST") {
      sendJson(res, 405, { error: "方法不允许" });
      return true;
    }
    const body = await readBody();
    const requester = typeof body.requester === "string" ? body.requester : undefined;
    const out = access.mode.request(body.mode, requester);
    // 失败不是「报错」而是「需要本机批准」：用 409 表达状态冲突比 403 更贴切。
    sendJson(res, out.ok ? 200 : 409, { ...out, status: access.mode.status() });
    return true;
  }

  if (pathname === "/api/device/approve") {
    if (method !== "POST") {
      sendJson(res, 405, { error: "方法不允许" });
      return true;
    }
    const body = await readBody();
    const code = typeof body.code === "string" ? body.code : "";
    const out = access.mode.approve(code);
    sendJson(res, out.ok ? 200 : 400, { ...out, status: access.mode.status() });
    return true;
  }

  if (pathname === "/api/device/deny") {
    if (method !== "POST") {
      sendJson(res, 405, { error: "方法不允许" });
      return true;
    }
    access.mode.deny();
    sendJson(res, 200, { ok: true, status: access.mode.status() });
    return true;
  }

  if (pathname === "/api/device/force") {
    if (method !== "POST") {
      sendJson(res, 405, { error: "方法不允许" });
      return true;
    }
    const body = await readBody();
    const mode = body.mode as AccessMode;
    if (mode !== "view" && mode !== "chat" && mode !== "full") {
      sendJson(res, 400, { error: "未知档位" });
      return true;
    }
    const out = access.mode.force(mode);
    sendJson(res, 200, { ...out, status: access.mode.status() });
    return true;
  }

  if (pathname === "/api/device/pairOpen") {
    if (method !== "POST") {
      sendJson(res, 405, { error: "方法不允许" });
      return true;
    }
    const pairing = access.registry.openPairing();
    sendJson(res, 200, { ok: true, pairing, devices: access.registry.list() });
    return true;
  }

  if (pathname === "/api/device/revoke") {
    if (method !== "POST") {
      sendJson(res, 405, { error: "方法不允许" });
      return true;
    }
    const body = await readBody();
    const id = typeof body.id === "string" ? body.id : "";
    sendJson(res, 200, access.registry.revoke(id));
    return true;
  }

  if (pathname === "/api/device/unlock") {
    if (method !== "POST") {
      sendJson(res, 405, { error: "方法不允许" });
      return true;
    }
    sendJson(res, 200, { ok: true, lockout: access.lockout.unlock() });
    return true;
  }

  return false;
}
