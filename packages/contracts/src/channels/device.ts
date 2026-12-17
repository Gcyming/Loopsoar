/**
 * 通道 device 域：远程设备访问（三档模式 / 配对 / 失败锁定）。
 *
 * 为什么这些通道全部 sensitive：它们决定「远方能不能操控这台机器」。
 * 一旦某个通道被绕过，前面所有权限档位都失去意义——所以宁可全部进受信 IPC 的四要素校验，
 * 也不要为了少写一行 payload 校验而开一条快路。
 *
 * 注意 approve / force / unlock 是**本机动作**：远程侧（手机 / 网页）没有对应端点，
 * 它们只会出现在桌面端设置页与本机命令行里。这不是 UI 约束，是协议面约束——
 * 远程侧根本拿不到这些通道。
 */
import { DeviceApproveSchema, DeviceRequestModeSchema, DeviceRevokeSchema } from "../validators.js";
import type { ChannelBinding } from "../validators.js";

export const deviceChannels: Record<string, ChannelBinding> = {
  /** 当前档位 + 待批准摘要（永不含批准码）。 */
  "device:status": {
    domain: "device",
    method: "status",
    request: null,
    sensitive: true,
  },
  /** 远程侧请求切档：降档/升 chat 免批准，升 full 只产生申请。 */
  "device:request": {
    domain: "device",
    method: "request",
    request: DeviceRequestModeSchema,
    sensitive: true,
  },
  /** 本机批准：出示 6 位码换 full。 */
  "device:approve": {
    domain: "device",
    method: "approve",
    request: DeviceApproveSchema,
    sensitive: true,
  },
  /** 本机拒绝当前申请。 */
  "device:deny": {
    domain: "device",
    method: "deny",
    request: null,
    sensitive: true,
  },
  /** 本机强制设档（紧急降档 / 诊断），清掉 pending。 */
  "device:force": {
    domain: "device",
    method: "force",
    request: DeviceRequestModeSchema,
    sensitive: true,
  },
  /** 本机生成一次性配对码。 */
  "device:openPairing": {
    domain: "device",
    method: "openPairing",
    request: null,
    sensitive: true,
  },
  /** 作废当前配对码。 */
  "device:cancelPairing": {
    domain: "device",
    method: "cancelPairing",
    request: null,
    sensitive: true,
  },
  /** 已配对设备列表（不含令牌摘要）。 */
  "device:list": {
    domain: "device",
    method: "list",
    request: null,
    sensitive: true,
  },
  /** 吊销一台设备。 */
  "device:revoke": {
    domain: "device",
    method: "revoke",
    request: DeviceRevokeSchema,
    sensitive: true,
  },
  /** 登录失败锁定状态。 */
  "device:lockout": {
    domain: "device",
    method: "lockout",
    request: null,
    sensitive: true,
  },
  /** 本机解除锁定。 */
  "device:unlock": {
    domain: "device",
    method: "unlock",
    request: null,
    sensitive: true,
  },
};
