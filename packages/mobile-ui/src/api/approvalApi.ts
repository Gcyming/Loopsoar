/**
 * 审批表决：POST /api/approvals/respond。
 *
 * requestId 来自 approval/request 帧；choice 三档与桌面一致。宿主 voters 恒含
 * "mobile"（本宿主版本），所以无需再判断 awaiting。
 */
import type { HostHttp } from "./http.js";
import { asBoolean, asRecord, asString } from "./frames.js";
import type { ApprovalChoice, ApprovalRespondResponse } from "./types.js";

export interface ApprovalApi {
  respond(requestId: string, choice: ApprovalChoice, customReason?: string): Promise<ApprovalRespondResponse>;
}

export function createApprovalApi(http: HostHttp): ApprovalApi {
  return {
    respond: async (requestId, choice, customReason) => {
      const body: Record<string, unknown> = { requestId, choice };
      if (customReason) body.customReason = customReason;
      const data = await http.postJson<unknown>("/api/approvals/respond", body);
      const record = asRecord(data);
      const responseRequestId = asString(record?.requestId) ?? requestId;
      return {
        ok: asBoolean(record?.ok) ?? asBoolean(record?.resolved) ?? false,
        resolved: asBoolean(record?.resolved) ?? false,
        requestId: responseRequestId,
      };
    },
  };
}
