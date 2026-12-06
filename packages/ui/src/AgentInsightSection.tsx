/**
 * 小芽与引擎两个分节的入口（Settings.tsx 只留两行 case）。
 *
 * 为什么合成一个组件：两页读的是同一份账本（她的成长 + 机器现状），
 * 拆成两个顶层组件就得各自处理"读取失败/加载中/未装配"三种状态——三份一样的代码，三处可能不一致。
 */
import * as React from "react";
import { EngineSection } from "./EngineSection.js";
import type { LoopsoarAPI } from "./types.js";

/** 可跳转的目标分节（soul 已并入本页，不再跳）。 */
type JumpId = "memory" | "rules" | "loop" | "providers";

export function AgentInsightSection({ api, onOpen }: {
  api: LoopsoarAPI | null;
  /** 跳转到其它分节（成长账 / 记忆 / 规则 / 供应商 / Loop）。 */
  onOpen?: (id: JumpId) => void;
}): React.JSX.Element {
  if (!api) return <div>设置接口不可用</div>;
  // 小芽与引擎合并成一页：她要读的账本和机器现状本来就是同一件事的两面。
  return <div><EngineSection api={api as never} onOpenSection={onOpen} /></div>;
}
