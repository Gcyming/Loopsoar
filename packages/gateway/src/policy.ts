/**
 * gateway 的路由表 = 权限规格（唯一产地）。
 *
 * 这张表是「远程侧能做什么」的全部事实，别的文件不许再判路径。
 * 表里没有的路径一律 404——这就是为什么 /api/device/approve、/api/device/force、
 * /api/device/unlock、/api/exec、/ws 在 gateway 上根本不存在：
 * 它们不是「被拒绝」，是**没有被实现**。把批准做成远程端点等于把批准作废。
 *
 * 档位映射沿用内核的语义（L0/L1→view，L2→chat，L3/L4→full），这里只是把它落到 HTTP 上。
 */
import type { AccessModeName } from "./protocol.js";

export interface GatewayRoute {
  path: string;
  methods: readonly string[];
  /** 所需最低档位。 */
  mode: AccessModeName;
  /** 公开路由：不需要令牌（健康检查、配对、锁定状态）。 */
  public?: boolean;
  /** 说明（写给下一个改这张表的人）。 */
  note?: string;
}

export const GATEWAY_ROUTES: readonly GatewayRoute[] = [
  {
    path: "/health",
    methods: ["GET"],
    mode: "view",
    public: true,
    note: "健康检查必须公开：监控/客户端要靠它判断「要不要配对」，此时还没有令牌。",
  },
  {
    path: "/api/lock-status",
    methods: ["GET"],
    mode: "view",
    public: true,
    note: "锁定状态公开：被锁时客户端要能显示「去本机解锁」，而不是看到一个 401 猜原因。",
  },
  {
    path: "/api/pair",
    methods: ["POST"],
    mode: "view",
    public: true,
    note: "配对本身就是「用一次性短码换令牌」，此刻还没有令牌可用。失败计入锁定。",
  },
  {
    path: "/api/device/status",
    methods: ["GET"],
    mode: "view",
    note: "档位状态可读；pending 只有时间摘要，没有批准码。",
  },
  {
    path: "/api/device/request",
    methods: ["POST"],
    mode: "view",
    note: "申请升档是**只读语义之外唯一允许在 view 档做的事**——否则被降到 view 的客户端永远升不回来。",
  },
  { path: "/api/sessions", methods: ["GET"], mode: "view", note: "会话列表：只读镜像。" },
  {
    path: "/api/fs/list",
    methods: ["GET"],
    mode: "view",
    note: "列目录：路径必须落在授权根内，敏感文件不出现（见 shell 侧 resolveRemotePath）。",
  },
  {
    path: "/api/fs/read",
    methods: ["GET"],
    mode: "view",
    note: "读文本：有体积上限；二进制与敏感文件一律拒绝，宁可报错也不给半截内容。",
  },
  {
    path: "/api/screenshot",
    methods: ["POST"],
    mode: "view",
    note: "抓屏：返回 image/jpeg 二进制。这是「看一眼进度」最核心的一条，也是 view 档存在的理由。",
  },
  { path: "/api/view", methods: ["GET"], mode: "view", note: "单个会话的投影：只读镜像。" },
  {
    path: "/api/chat",
    methods: ["POST"],
    mode: "chat",
    note: "对话档：能让本机 Agent 干活，但执行仍走本机沙箱与确认。",
  },
  {
    path: "/api/models",
    methods: ["GET"],
    mode: "view",
    note: "PC 上的供应商 / 模型清单与当前选择：只读，view 档就能看。",
  },
  {
    path: "/api/models/active",
    methods: ["POST"],
    mode: "chat",
    note: "切换 PC 的激活供应商 / 模型：**写操作**，改的是电脑上的全局配置，所以是 chat 档。",
  },
  {
    path: "/api/workspaces",
    methods: ["GET"],
    mode: "view",
    note: "PC 的工作区列表（手机端要按工作区分组显示会话）。",
  },
  {
    path: "/api/timeline",
    methods: ["GET"],
    mode: "view",
    note: "完整时间线（消息 + 工具调用）：只读镜像，view 档就能看全过程。",
  },
  {
    path: "/api/approvals",
    methods: ["GET"],
    mode: "chat",
    note: "待确认的权限请求。chat 档才允许看——它们本身就是'要不要放行'的决策信息。",
  },
  {
    path: "/api/approvals/respond",
    methods: ["POST"],
    mode: "chat",
    note: "远程回答确认。结算走桌面端同一条链路（chatService.resolvePermission），不是旁路。",
  },
  {
    path: "/api/asks",
    methods: ["GET"],
    mode: "chat",
    note: "待回答的 ask_user（Agent 在等人回答）。",
  },
  {
    path: "/api/asks/respond",
    methods: ["POST"],
    mode: "chat",
    note: "远程回答 ask_user；与桌面弹窗共用同一个 AskBus 结算路径。",
  },
  {
    path: "/api/exec",
    methods: ["POST"],
    mode: "full",
    note: "执行面：full 档 + 偏好开关 gatewayExecEnabled + 宿主硬规则 + 审计。三者缺一不可。",
  },
];

/**
 * 永远不存在的路径（写在这里是为了让守卫测试能断言「它们 404」）。
 * 这不是「暂时没有」，是设计约束：批准/强制/解锁/执行都属于本机。
 */
export const GATEWAY_FORBIDDEN_PATHS: readonly string[] = [
  "/api/device/approve",
  "/api/device/deny",
  "/api/device/force",
  "/api/device/unlock",
  "/api/device/pairOpen",
  "/api/device/revoke",
  "/api/write-file",
  "/api/input",
  "/ws",
];

export function findRoute(pathname: string, method: string): GatewayRoute | null {
  const upper = method.toUpperCase();
  for (const route of GATEWAY_ROUTES) {
    if (route.path !== pathname) continue;
    if (!route.methods.includes(upper)) continue;
    return route;
  }
  return null;
}

/** 该路径是否登记过（用于区分 405 与 404：方法不对是 405，路径没有是 404）。 */
export function pathExists(pathname: string): boolean {
  return GATEWAY_ROUTES.some((route) => route.path === pathname);
}
