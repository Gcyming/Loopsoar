import { createHash } from "node:crypto";
import type {
  ScreenTransferApprovalRequest,
  ScreenTransferApprovalResult,
} from "loopsoar-services";
import type {
  ScreenApprovalBinding,
  ScreenApprovalTable,
} from "./approval.js";

function hash(value: unknown): string {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex").slice(0, 20);
}

function abortError(): Error {
  return new DOMException("Aborted", "AbortError");
}

export function transferApprovalBinding(request: ScreenTransferApprovalRequest): ScreenApprovalBinding {
  const destination = request.destination;
  return {
    runId: request.runId,
    revision: request.revision,
    epoch: request.epoch,
    scopeId: "transfer",
    target: `${request.source.label} · ${request.source.fieldName} → ${destination.label} · ${destination.fieldName}`.slice(0, 180),
    actionDigest: request.payloadDigest,
    consequence: request.consequence.slice(0, 240),
    focusToken: hash([
      request.source.id,
      request.source.instance,
      request.source.version,
      request.source.fieldName,
      destination.id,
      destination.instance,
      destination.fieldName,
    ]),
    transfer: {
      sourceId: request.source.id,
      sourceLabel: request.source.label.slice(0, 100),
      fieldName: request.source.fieldName.slice(0, 96),
      valuePreview: request.source.value.slice(0, 2_000),
      destinationId: destination.id,
      destinationLabel: destination.label.slice(0, 100),
      destinationField: destination.fieldName.slice(0, 96),
    },
  };
}

/**
 * 把 ScreenTransferCoordinator 的批准端口接到本机 ScreenApprovalTable。
 * 因 `screen:answer` 已经操作同一张表，跨应用移交无需新增远程批准通道，
 * 也不能被远程 AskBus 或模型参数代批。
 */
export class ScreenTransferApprovalBridge {
  constructor(private readonly table: ScreenApprovalTable) {}

  async requestApproval(
    request: ScreenTransferApprovalRequest,
    signal: AbortSignal,
  ): Promise<ScreenTransferApprovalResult> {
    if (signal.aborted) throw abortError();
    const binding = transferApprovalBinding(request);
    const asked = this.table.request(binding);
    const pending = this.table.pending().find((entry) => entry.requestId === asked.requestId);
    if (!pending) return { decision: "deny" };
    const decision = await this.waitDecision(asked.requestId, asked.decision, signal);
    if (decision !== "allowOnce") return { decision: "deny" };
    return {
      decision: "allowOnce",
      token: asked.requestId,
      grant: [
        request.source.id,
        request.destination.id,
        request.source.fieldName,
      ],
      expiresAt: pending.expiresAt,
    };
  }

  async consumeApproval(input: {
    readonly token: string;
    readonly request: ScreenTransferApprovalRequest;
  }): Promise<boolean> {
    return this.table.consume(input.token, transferApprovalBinding(input.request));
  }

  async cancelApproval(token: string): Promise<void> {
    this.table.revoke(token);
  }

  private waitDecision(
    requestId: string,
    decision: Promise<"allowOnce" | "deny">,
    signal: AbortSignal,
  ): Promise<"allowOnce" | "deny"> {
    return new Promise((resolve, reject) => {
      const aborted = (): void => {
        this.table.revoke(requestId);
        reject(abortError());
      };
      if (signal.aborted) {
        aborted();
        return;
      }
      signal.addEventListener("abort", aborted, { once: true });
      decision.then(
        (value) => {
          signal.removeEventListener("abort", aborted);
          resolve(value);
        },
        (error) => {
          signal.removeEventListener("abort", aborted);
          reject(error);
        },
      );
    });
  }
}
