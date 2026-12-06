/**
 * 工作区（"项目"）列表 API：对话抽屉按它分组。
 *
 * 为什么不复用 /api/settings 里的 workspaceRoot：那只是根目录，
 * 分组需要的是"根之下的子目录清单 + 每个目录的会话数"，两件事。
 */
import type { HostHttp } from "./http.js";

export interface WorkspaceSummary {
  id: string;
  name: string;
  path: string;
  exists: boolean;
  sessionCount: number;
}

export interface WorkspacesApi {
  list: () => Promise<WorkspaceSummary[]>;
  create: (name: string) => Promise<WorkspaceSummary>;
  /**
   * 登记一个「已经存在的目录」为工作区。
   * 与 create 并列而不是合成一个方法：create 只要一个名字（宿主负责建目录），
   * add 要一条绝对路径（目录已经由系统文件管理器选好了），参数语义完全不同。
   */
  add: (path: string) => Promise<WorkspaceSummary>;
}

export function createWorkspacesApi(http: HostHttp): WorkspacesApi {
  return {
    async list() {
      const response = await http.getJson<{ workspaces: WorkspaceSummary[] }>("/api/workspaces");
      return response.workspaces;
    },
    async create(name: string) {
      const response = await http.postJson<{ workspace: WorkspaceSummary }>("/api/workspace/create", { name });
      return response.workspace;
    },
    async add(path: string) {
      const response = await http.postJson<{ workspace: WorkspaceSummary }>("/api/workspace/add", { path });
      return response.workspace;
    },
  };
}
