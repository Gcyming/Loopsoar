/**
 * 选择内置供应商模型时，执行者与模型必须一起落定。
 * 先把所属内置智能体设为当前执行者，避免旧默认外部 CLI 接管下一轮。
 */
export interface BuiltinModelSelectionCallbacks {
  onChooseAgent?: (agentId: string) => void;
  onChooseModel: (modelId: string, providerId: string) => void;
}

export function chooseBuiltinModel(
  agentId: string,
  modelId: string,
  providerId: string,
  callbacks: BuiltinModelSelectionCallbacks,
): void {
  callbacks.onChooseAgent?.(agentId);
  callbacks.onChooseModel(modelId, providerId);
}
