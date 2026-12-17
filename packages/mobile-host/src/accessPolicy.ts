/**
 * 移动端宿主的「路径 → 档位」表。
 *
 * 为什么不复用 core 的 ENDPOINT_REQUIRES：那张表登记的是**桌面远程访问服务**的端点
 * （/api/screenshot、/api/exec、/ws 那一套），与本宿主的 /api/view、/api/chat/send 名字不重叠。
 * 混用会让所有移动端接口落到「未登记」上。判定逻辑（rank / 空闲降级 / 批准）仍然共用 core——
 * 每端只维护自己的路由表，这是「引擎与策略同核，壳层各端各自实现」的具体落法。
 *
 * 兜底：未登记的路径一律 full（fail-closed）。加新路由忘了登记，代价是「要先在本机升档」，
 * 而不是「默认对远程放开」。
 */
import type { AccessMode } from "loopsoar-core/device";

interface Rule {
  /** 精确路径或前缀（以 "/" 结尾表示前缀）。 */
  path: string;
  /** 只对某个方法生效；缺省表示所有方法。 */
  method?: string;
  mode: AccessMode;
}

/**
 * 登记顺序 = 判定顺序（先精确、后前缀）。同一路径既有带方法的规则又有通配规则时，
 * 带方法的规则必须排在前面——否则 PUT /api/settings 会被 GET 的 view 规则先接走。
 */
const RULES: Rule[] = [
  // ── 只读：看得到状态就能看，不需要对话权限 ──
  { path: "/api/health", mode: "view" },
  { path: "/api/pair", mode: "view" },
  { path: "/api/view", mode: "view" },
  { path: "/api/events", mode: "view" },
  { path: "/api/sessions", mode: "view" },
  { path: "/api/workspaces", mode: "view" },
  { path: "/api/todos", mode: "view" },
  { path: "/api/tools", mode: "view" },
  { path: "/api/runtimes", mode: "view" },
  { path: "/api/skills", mode: "view" },
  { path: "/api/skill", mode: "view" },
  { path: "/api/rules", mode: "view" },
  { path: "/api/extensions", mode: "view" },
  { path: "/api/memory", method: "GET", mode: "view" },
  { path: "/api/memory/stats", mode: "view" },
  { path: "/api/memory/graph", mode: "view" },
  { path: "/api/schedules", method: "GET", mode: "view" },
  { path: "/api/loop", method: "GET", mode: "view" },
  { path: "/api/mcp", method: "GET", mode: "view" },
  { path: "/api/browser/state", mode: "view" },
  { path: "/api/browse", mode: "view" },
  { path: "/api/browse/", mode: "view" },
  { path: "/api/models", mode: "view" },
  { path: "/api/settings", method: "GET", mode: "view" },
  { path: "/api/fs/list", mode: "view" },
  { path: "/api/fs/read", mode: "view" },
  { path: "/api/session/export", mode: "view" },
  // 设备档位本身：查询随时；申请/批准由控制器内部再判（批准码只在本机）
  { path: "/api/device/", mode: "view" },

  // ── 对话：能让 Agent 干活、能审批、能改设置，但不能直接执行命令 ──
  { path: "/api/chat/send", mode: "chat" },
  { path: "/api/chat/stop", mode: "chat" },
  { path: "/api/approvals/respond", mode: "chat" },
  { path: "/api/ask/respond", mode: "chat" },
  { path: "/api/settings", mode: "chat" },
  { path: "/api/settings/test", mode: "chat" },
  { path: "/api/session/", mode: "chat" },
  { path: "/api/workspace/", mode: "chat" },
  { path: "/api/memory", mode: "chat" },
  { path: "/api/memory/", mode: "chat" },
  { path: "/api/mcp/", mode: "chat" },
  { path: "/api/extension/", mode: "chat" },
  { path: "/api/schedules/", mode: "chat" },
  { path: "/api/loop/", mode: "chat" },
  { path: "/api/content/import", mode: "chat" },
  { path: "/api/browser/", mode: "chat" },
  { path: "/api/models/", mode: "chat" },

  // ── 全权：执行、写盘、终端。等价于把机器交出去，必须本机批准 ──
  { path: "/ws", mode: "full" },
  { path: "/ws/terminal", mode: "full" },
  { path: "/api/terminal", mode: "full" },
  { path: "/api/fs/", mode: "full" },
  { path: "/api/exec", mode: "full" },
];

/** 该请求需要的最低档位。 */
export function requiredModeForMobile(pathname: string, method = "GET"): AccessMode {
  const upper = method.toUpperCase();
  for (const rule of RULES) {
    if (rule.method && rule.method !== upper) continue;
    if (rule.path.endsWith("/")) {
      if (pathname.startsWith(rule.path)) return rule.mode;
    } else if (pathname === rule.path) {
      return rule.mode;
    }
  }
  return "full";
}

/** 供测试与文档：整张表。 */
export function mobileAccessRules(): readonly Rule[] {
  return RULES;
}
