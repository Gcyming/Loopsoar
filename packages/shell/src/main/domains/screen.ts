import type {
  ScreenActionResult,
  ScreenAnswerInput,
  ScreenControlInput,
  ScreenPickInput,
  ScreenReviseInput,
  ScreenStartInput,
} from "loopsoar-contracts";
import { handleTrusted, type TrustedEventGuard, type TrustedIpcDeps } from "../trustedIpc.js";

export function localOwner(
  sender: unknown,
  frame: unknown,
  owner: unknown,
  main: unknown,
): boolean {
  return sender === owner && frame === main;
}

export interface ScreenOwnerIdentity {
  readonly sender: unknown;
  readonly frame: unknown;
}

export interface ScreenController {
  pick(input: ScreenPickInput): Promise<ScreenActionResult>;
  start(input: ScreenStartInput): Promise<ScreenActionResult>;
  control(input: ScreenControlInput): Promise<ScreenActionResult>;
  revise(input: ScreenReviseInput): Promise<ScreenActionResult>;
  answer(input: ScreenAnswerInput): Promise<ScreenActionResult>;
}

export interface ScreenDomainDeps extends TrustedIpcDeps {
  screen?: ScreenController;
  getOwner: () => ScreenOwnerIdentity | null;
}

function localOwnerGuard(getOwner: () => ScreenOwnerIdentity | null): TrustedEventGuard {
  return (event): string | null => {
    const owner = getOwner();
    if (!owner) return "OWNER_UNAVAILABLE";
    const current = event as { sender?: unknown; senderFrame?: unknown };
    return localOwner(current.sender, current.senderFrame, owner.sender, owner.frame)
      ? null
      : "NOT_LOCAL_OWNER";
  };
}

export function registerScreenDomain(deps: ScreenDomainDeps): void {
  const guard = localOwnerGuard(() => deps.getOwner());
  const unavailable = async (): Promise<ScreenActionResult> => ({
    ok: false,
    error: "SCREEN_UNAVAILABLE",
  });
  const run = async (
    call: (controller: ScreenController) => Promise<ScreenActionResult>,
  ): Promise<ScreenActionResult> => deps.screen ? call(deps.screen) : unavailable();

  handleTrusted(deps, "screen:pick", (payload) => run((screen) => screen.pick(payload as ScreenPickInput)), guard);
  handleTrusted(deps, "screen:start", (payload) => run((screen) => screen.start(payload as ScreenStartInput)), guard);
  handleTrusted(deps, "screen:control", (payload) => run((screen) => screen.control(payload as ScreenControlInput)), guard);
  handleTrusted(deps, "screen:revise", (payload) => run((screen) => screen.revise(payload as ScreenReviseInput)), guard);
  handleTrusted(deps, "screen:answer", (payload) => run((screen) => screen.answer(payload as ScreenAnswerInput)), guard);
}
