import type { NativeMembershipRecord } from "../../../shared/native-replica.d.ts";
import type { RelayAccountOperation, RelayAccountReply } from "../../../shared/relay-account-contract.d.ts";
import { collaborationState } from "./collaboration-owner.ts";

type AccountLevel = Extract<RelayAccountReply, { kind: "member" }>["level"];

interface AccountAccessPorts {
  readonly script: string;
  readonly ask: (operation: RelayAccountOperation) => Promise<RelayAccountReply | undefined>;
  readonly holds: (record: NativeMembershipRecord) => boolean;
  readonly install: (token: string, level: AccountLevel, replaces: NativeMembershipRecord) => Promise<"opened" | "reopen" | "unavailable">;
  readonly checking: () => void;
  readonly settled: () => void;
}

export function createAccountAccess({ script, ask, holds, install, checking, settled }: AccountAccessPorts) {
  let recovering = false, joined = false;

  async function recover(previous: NativeMembershipRecord): Promise<void> {
    const current = () => holds(previous);
    if (recovering || !current()) return;
    const owner = collaborationState();
    checking();
    recovering = true;
    const exchange = () => ask(["exchange", script]);
    try {
      let result = await exchange();
      if (result?.kind === "failed" && result.reason === "unreachable" && current()) result = await exchange();
      if (!current()) return;
      if (result?.kind === "failed" && (result.reason === "unreachable" || result.reason === "storage")) {
        owner.setPasswordRecoveryCheck("retryable");
        return;
      }
      if (result?.kind === "credential" && result.token !== previous.token) {
        joined = true;
        if (await install(result.token, result.level, previous) !== "unavailable") return;
      }
      if (current()) {
        settled();
        owner.setRefusal("access-removed");
      }
    } catch {
      if (current()) owner.setPasswordRecoveryCheck("retryable");
    } finally { recovering = false; }
  }

  async function join(previous: NativeMembershipRecord | undefined): Promise<void> {
    if (joined || !previous || previous.role === "owner" || previous.accountEditor || !holds(previous)) return;
    joined = true;
    try {
      const granted = await ask(["exchange", script, previous.token]);
      if (granted?.kind !== "credential" || granted.token === previous.token) return;
      if (previous.role === "guest" && granted.level === "viewer") return;
      // why: an older relay ties this access to the link and makes no member, so the link's own access stays
      const member = await ask(["membership", script]);
      if (member?.kind === "member" && holds(previous)) await install(granted.token, granted.level, previous);
    } catch (error) { console.error(error); }
  }

  return { recover, join };
}
