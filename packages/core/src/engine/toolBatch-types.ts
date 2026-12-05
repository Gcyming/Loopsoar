/**
 * 工具权限形状（避免 engine 反向依赖 tools/registry 的具体类型）。
 * 与 `ToolPermissions` 结构一致：新增权限位时这里和 registry 要同时改（有类型守卫测试）。
 */
export interface ToolPermissionShape {
  read?: boolean;
  write?: boolean;
  terminal?: boolean;
  network?: boolean;
  browser?: boolean;
}
