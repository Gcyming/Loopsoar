/**
 * 器魂的「六路锋刃」视角（soul/stages）。
 *
 * 分层（为什么这样切）：
 *   · 「这一路有哪些工具」的单一产地在 `loopsoar-contracts` 的 `LOOP_STAGE_CATALOG`，
 *     这里**直接 import**，不复制、不生成（复制必然漂移）。
 *   · 「用户说什么话时该想起这一路」是器魂的判断知识，属于本模块。
 *     两者职责不同，所以一个在契约层、一个在器魂层，不是同一份数据的两个副本。
 *
 * 零 IO、零 Electron、纯数据与纯函数：与 core 内其它模块（permissions/rules）同等约束。
 */
import {
  LOOP_STAGE_CATALOG,
  LOOP_STAGE_IDS,
  type LoopStageId,
} from "loopsoar-contracts/schemas";

/** 她眼里每一路的一句话：什么时候该想起它。 */
export const STAGE_WHEN: Readonly<Record<LoopStageId, string>> = {
  plan: "事情说不清、要先拆开时",
  research: "她不知道、或需要原始来源时",
  browse: "要去看一个具体页面时",
  interact: "要在页面上点、填、翻页时",
  workspace: "要落成文件、跑命令、做表格时",
  delegate: "要并行、要查旧账、要沉淀经验时",
};

/**
 * 触发词：用户这样说时，这一路值得想起。
 *
 * 刻意保持「短、具体、可解释」——不用模糊同义扩展。
 * 命中判据是**包含**（inclusion），不是分词；中文短句下比词边界更稳。
 */
export const STAGE_TRIGGERS: Readonly<Record<LoopStageId, readonly string[]>> = {
  plan: [],
  research: [
    "查一下", "查查", "搜一下", "搜索", "找资料", "是什么", "为什么", "怎么",
    "百科", "文档", "最新", "官网", "来源", "确认一下", "核实",
  ],
  browse: [
    "网页", "网站", "页面", "打开", "网址", "链接", "http://", "https://", "浏览器",
  ],
  interact: [
    "点击", "点一下", "填写", "填一下", "登录", "登陆", "下单", "提交",
    "选一个", "选择", "上传", "勾选", "翻页", "滚动", "拖",
  ],
  workspace: [
    "文件", "文件夹", "代码", "脚本", "运行", "执行", "命令", "excel", "xlsx",
    "word", "docx", "pdf", "表格", "保存", "写入", "读取", "导出", "改成",
    "整理成", "汇总", "合并", "重命名", "删除", "项目", "仓库", "配置",
    "package.json", "json", "yaml", "toml", "bug", "报错", "错误", "修复",
    "重构", "实现", "编译", "构建", "测试",
  ],
  delegate: [
    "并行", "同时", "几个任务", "多个任务", "子任务", "委派", "分工",
    "以前的", "上次说的", "记忆", "经验", "技能",
  ],
};

/** 交付信号：出现这些词，说明用户要的不是回答，是一个产物。 */
export const DELIVERY_WORDS: readonly string[] = [
  "帮我", "替我", "给我做", "给我写", "整理成", "导出", "生成", "做一个",
  "写一个", "弄一个", "搞定", "跑一下", "执行一下", "批量",
];

/** 某一路的完整视图：她的视角 + 契约层的工具清单。 */
export interface SoulStageView {
  id: LoopStageId;
  name: string;
  nameEn: string;
  /** 什么时候想起它。 */
  when: string;
  /** 这一路能砍什么（来自 LOOP_STAGE_CATALOG，只读）。 */
  tools: readonly string[];
  toolCount: number;
  /** 开这一路时注入的能力提示（契约层原文，供器魂在决策理由里引用）。 */
  prompt: string;
}

/** 六路锋刃的完整视图，顺序与 LOOP_STAGE_IDS 一致。 */
export function stageViews(): SoulStageView[] {
  const byId = new Map(LOOP_STAGE_CATALOG.map((stage) => [stage.id, stage]));
  return LOOP_STAGE_IDS.map((id) => {
    const def = byId.get(id);
    const tools = def?.tools ?? [];
    return {
      id,
      name: def?.name ?? id,
      nameEn: def?.nameEn ?? id,
      when: STAGE_WHEN[id],
      tools,
      toolCount: tools.length,
      prompt: def?.prompt ?? "",
    };
  });
}

/** 本模块实际可用的锋刃总数（用于自检与展示）。 */
export function stageToolTotal(): number {
  return stageViews().reduce((sum, stage) => sum + stage.toolCount, 0);
}

/**
 * 命中哪些阶段。返回顺序固定为 LOOP_STAGE_IDS 的顺序，保证结果可复现。
 *
 * 为什么不用词边界分词：中文触发词多为 1–3 字，"打开网页"这类连写很常见；
 * 用包含判据 + 短词表，行为可预测、可单测。
 */
export function hitStages(text: string): LoopStageId[] {
  const value = (text ?? "").trim();
  if (!value) return [];
  return LOOP_STAGE_IDS.filter((id) =>
    STAGE_TRIGGERS[id].some((word) => value.includes(word)),
  );
}

/** 是否含交付信号。 */
export function hasDeliverySignal(text: string): boolean {
  const value = text ?? "";
  return DELIVERY_WORDS.some((word) => value.includes(word));
}
