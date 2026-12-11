/**
 * 移动端设置分区（与 PC 的 SECTIONS 同构，只是裁到手机上真的有意义的那些）。
 *
 * 排序沿用 PC 的原则：越宽泛越靠上；功能相近的相邻。
 * 每一项都对应一个独立页面（手机没有左右分栏，列表 → 详情 + 返回键是唯一合理的形态）。
 */
import type { IconName } from "../icons/index.js";

export type SettingsSectionId =
  | "model"
  | "loop"
  | "schedules"
  | "permissions"
  | "general"
  | "browser"
  | "workspace"
  | "memory"
  | "skills"
  | "rules"
  | "mcp"
  | "extensions"
  | "about";

export interface SettingsSection {
  id: SettingsSectionId;
  icon: IconName;
  title: string;
  /** 一句话说明这一页管什么（PC 的侧栏也是这么写的）。 */
  hint: string;
}

export const SETTINGS_SECTIONS: SettingsSection[] = [
  { id: "model", icon: "agent", title: "模型与供应商", hint: "选择模型、配置 API Key" },
  { id: "schedules", icon: "clock", title: "定时任务", hint: "到点自动跑一轮新会话" },
  // 循环紧跟模型：它决定"模型怎么做事"，是同一层级的策略选择（对齐 PC 的 Loop Studio 位置）。
  { id: "loop", icon: "auto", title: "执行循环", hint: "规划/检索/执行策略、阶段开关、完全自定义" },
  { id: "permissions", icon: "lock", title: "权限", hint: "文件、终端、网络的操作边界" },
  { id: "general", icon: "settings", title: "通用", hint: "搜索引擎、上下文、小芽" },
  { id: "browser", icon: "globe", title: "浏览器", hint: "界面形态、脚本、第三方资源" },
  { id: "workspace", icon: "folders", title: "工作区与存储", hint: "目录、数据位置" },
  { id: "memory", icon: "brain", title: "记忆", hint: "查看、搜索、添加、删除" },
  { id: "skills", icon: "bulb", title: "技能", hint: "SKILL.md 清单与正文" },
  { id: "rules", icon: "fileText", title: "规则", hint: "AGENTS.md 与生效的守卫" },
  // MCP 放在工作区之后、关于之前：它是"接外部能力"，比"看版本"重要，但不属于日常操作。
  { id: "mcp", icon: "plug", title: "MCP 服务器", hint: "连接外部工具服务（stdio / HTTP）" },
  { id: "extensions", icon: "sparkle", title: "扩展", hint: "本机扩展的启停与日志" },
  { id: "about", icon: "info", title: "关于", hint: "版本、工具清单" },
];

export function sectionOf(id: SettingsSectionId): SettingsSection | undefined {
  return SETTINGS_SECTIONS.find((section) => section.id === id);
}
