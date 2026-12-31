import { InvitationSnapshotError, readInvitationSeed } from "../../adapters/collab/native/invitation-snapshot.ts";
import { requestJoinApproval } from "../../adapters/collab/native/join-approval.ts";
import { exchangeLinkPassword } from "../../adapters/collab/native/password-exchange.ts";
import { openNativeSession } from "../../adapters/collab/native/session.ts";
import { startupReady } from "../../application/startup-signal.ts";
import { mountJoinDialog } from "../../features/collaboration/join.ts";
import { announceCollaboration } from "../../features/collaboration/announcements.ts";
import type { JoinRequest, JoinDialogPorts, JoinPreview } from "../../features/collaboration/ports.ts";
import { sanitizeHtml } from "../richtext.ts";
import { waitDuringLifetime } from "../startup/page-lifetime.ts";
import { newTabControls } from "./newtab.ts";
import { chromePreferences } from "./ports/preferences.ts";
import { getEditorName } from "./preferences-owner.ts";
import { sharedEntry } from "./shared-entry.ts";
import { captureDocumentOpeningLifetime } from "./transition-owners.ts";
import { holdDesktopDocumentPublication } from "./desktop-owners.ts";
import { desktopPort } from "../../adapters/desktop/desktop-port.ts";
import { focusDesktopSharedScript } from "../../adapters/collab/native/desktop-local-store.ts";
import { relaySocketUrl, relayUrlAllowed } from "./relay-address.ts";
import { desktopHandoffHref, isSharedScriptId, readSharedScriptIdentity } from "../../../shared/shared-script.ts";
import type { SharedBeatTarget, SharedScriptIdentity } from "../../../shared/shared-script.ts";
import { readJoinDeployment } from "../../../shared/join-http.ts";
import { isScriptToken } from "../../../shared/link-password.ts";
import { wireAccountScriptJoin } from "./ports/account-scripts.ts";
import { sharedBeatRelease } from "./ports/beat-links.ts";
import { inOlderFormat, OLDER_FORMAT_REFUSED } from "./retained-shared-script.ts";
import type { RetainedSharedScript } from "./retained-shared-script.ts";
import type { SharedSwitchOutcome } from "./shared-session.ts";
import { relayAccountsPort } from "./ports/relay-accounts.ts";
import { rememberedAccountScope } from "./share-capability.ts";
import type { ShareHostScope } from "../../application/collaboration/share-host.ts";

declare let splitpageInvitation: { readonly script: string; readonly token: string } | false | null;

function readLink(request: Exclude<JoinRequest, { kind: "account" }>):{ script: string; token: string; origin: string } | null {
  try {
    const url = new URL(request.kind === "paste" ? request.link.trim() : location.origin);
    if (!relayUrlAllowed(url)) return null;
    if (request.kind === "browser") return request.invitation ? { ...request.invitation, origin: url.origin } : null;
    const [script, extra] = url.searchParams.getAll("join");
    const token = url.hash.slice(1);
    return extra === undefined && isSharedScriptId(script) && isScriptToken(token)
      ? { script, token, origin: url.origin } : null;
  } catch { return null; }
}

type RelayAccountInvoke = NonNullable<ReturnType<typeof relayAccountsPort>>;
type AccountLevel = Extract<Awaited<ReturnType<RelayAccountInvoke>>, { kind: "member" }>["level"];

export type AccountHandoffCheck =
  | { readonly kind: "member"; readonly origin: string; readonly level: AccountLevel }
  | { readonly kind: "failed"; readonly reason: "no-account" | "not-member" | "relay-unreachable" | "account-refused" };

function accountOrigin(deployment: string, scope: ShareHostScope | null): string | null {
  if (!scope || scope.deployment !== deployment) return null;
  const address = URL.parse(scope.address);
  return address && relayUrlAllowed(address) ? address.origin : null;
}

export async function checkAccountHandoff({ deployment, script }: SharedScriptIdentity, scope: ShareHostScope | null,
  invoke: RelayAccountInvoke | undefined): Promise<AccountHandoffCheck> {
  const origin = accountOrigin(deployment, scope);
  if (!origin || !invoke) return { kind: "failed", reason: "no-account" };
  let member: Awaited<ReturnType<RelayAccountInvoke>>;
  try { member = await invoke(origin, deployment, ["membership", script]); }
  catch { return { kind: "failed", reason: "account-refused" }; }
  if (member.kind === "member") return { kind: "member", origin, level: member.level };
  if (member.kind === "signed-out") return { kind: "failed", reason: "no-account" };
  if (member.kind === "not-member") return { kind: "failed", reason: "not-member" };
  return { kind: "failed", reason: member.kind === "failed" && member.reason === "unreachable" ? "relay-unreachable" : "account-refused" };
}

type SharedTarget = { readonly deployment: string; readonly script: string; readonly relayUrl: string };
type EnterShared = (entry: RetainedSharedScript, signal: AbortSignal) => Promise<SharedSwitchOutcome | undefined>;

const enterThroughSharedEntry: EnterShared = async (entry, signal) => sharedEntry()?.enter(entry, signal);

async function enterSharedScript(target: SharedTarget, connected: (value: boolean) => void,
  cancel: AbortSignal, progress: (remaining: number) => void,
  prepare: () => Promise<NonNullable<RetainedSharedScript["invitation"]> | string>, enter: EnterShared = enterThroughSharedEntry) {
  const opening = captureDocumentOpeningLifetime();
  const joining = AbortSignal.any([opening.signal, cancel]);
  try { await waitDuringLifetime(opening.settled, joining); }
  catch { return "opening-pending"; }
  const invitation = await prepare();
  if (joining.aborted) return "opening-pending";
  if (typeof invitation === "string") return invitation;
  const publish = holdDesktopDocumentPublication();
  try {
    const outcome = await enter({ ...target, invitation, onRelayConnected: connected, onPictureProgress: progress }, joining);
    if (!outcome?.ok) return outcome?.reason ?? "opening-pending";
    newTabControls()?.closeNewTabPage();
    announceCollaboration(document, "Joined the shared script.");
    return null;
  } finally { publish(); }
}

export function accountPreview(invoke: RelayAccountInvoke, origin: string, target: SharedTarget,
  level: AccountLevel, connected: (value: boolean) => void, enter: EnterShared = enterThroughSharedEntry): JoinPreview {
  return {
    kind: "ready", title: "Shared script", role: level,
    join: (cancel, progress) => enterSharedScript(target, connected, cancel, progress, async () => {
      let granted: Awaited<ReturnType<RelayAccountInvoke>>;
      try { granted = await invoke(origin, target.deployment, ["exchange", target.script]); }
      catch { return "account-refused"; }
      if (granted.kind === "credential") return { token: granted.token, accountLevel: granted.level };
      return granted.kind === "failed" && granted.reason === "unreachable" ? "relay-unreachable" : "account-refused";
    }, enter)
  };
}

function openJoinScreen(request: Extract<JoinRequest, { kind: "browser" | "account" }> | undefined, connected: (value: boolean) => void,
  settled: () => void, desktopHandoff?: string) {
  const ports: JoinDialogPorts = {
    identity: chromePreferences,
    editor: getEditorName,
    async check(link, lifetime, password, approval) {
      const invitation = link.kind === "account" ? null : readLink(link);
      if (link.kind !== "account" && !invitation) return { kind: "failed", reason: "bad-link" };
      let openingSignal: AbortSignal | undefined;
      try {
        const ready = startupReady();
        if (!ready) return { kind: "failed", reason: "opening-pending" };
        await waitDuringLifetime(ready, lifetime);
        const opening = captureDocumentOpeningLifetime();
        openingSignal = opening.signal;
        const signal = AbortSignal.any([lifetime, opening.signal]);
        await waitDuringLifetime(opening.settled, signal);
        const invoke = relayAccountsPort();
        if (link.kind === "account") {
          const desktop = desktopPort();
          if (desktop && await focusDesktopSharedScript(desktop.nativeReplica, link.deployment, link.script)) return { kind: "focused" };
          const checked = await checkAccountHandoff(link, rememberedAccountScope(), invoke);
          signal.throwIfAborted();
          const relayUrl = checked.kind === "member" ? relaySocketUrl(checked.origin) : null;
          if (checked.kind === "failed" || !invoke || !relayUrl) return checked.kind === "failed" ? checked : { kind: "failed", reason: "no-account" };
          return accountPreview(invoke, checked.origin, { deployment: link.deployment, script: link.script, relayUrl }, checked.level, connected);
        }
        if (!invitation) return { kind: "failed", reason: "bad-link" };
        const { origin, script, token } = invitation;
        const deploymentPath = link.kind === "paste" ? "/api/deployment" : "/index.html";
        const identity = await readJoinDeployment(() => fetch(new URL(deploymentPath, origin), {
          method: "HEAD", cache: "no-store", redirect: "error", credentials: "omit",
          signal: AbortSignal.any([signal, AbortSignal.timeout(30_000)])
        }));
        signal.throwIfAborted();
        if (identity.kind !== "deployment") return { kind: "failed", reason: identity.kind === "temporary" ? "relay-unreachable" : "bad-link" };
        const { deployment } = identity;
        const desktop = desktopPort();
        if (desktop && await focusDesktopSharedScript(desktop.nativeReplica, deployment, script)) return { kind: "focused" };
        const relayUrl = relaySocketUrl(origin) as string;
        const member = !approval && password === undefined ? await invoke?.(origin, deployment, ["membership", script]) : undefined;
        signal.throwIfAborted();
        const target = { deployment, script, relayUrl };

        if (invoke && member?.kind === "member") return accountPreview(invoke, origin, target, member.level, connected);
        if (member && member.kind !== "signed-out" && member.kind !== "not-member") {
          return { kind: "failed", reason: member.kind === "failed" && member.reason === "unreachable" ? "relay-unreachable" : "account-refused" };
        }
        const exchange = approval
          ? await requestJoinApproval(origin, script, token, approval, password ?? null, signal)
          : password === undefined ? null : await exchangeLinkPassword(origin, script, token, password, signal);
        if (exchange?.kind === "failed") return exchange;
        const credential = exchange?.token ?? token;
        const seed = await readInvitationSeed(relayUrl, script, credential, signal);
        const preview = openNativeSession({ kind: "stored-script", state: seed.state }, { actor: getEditorName(), sanitize: sanitizeHtml });
        try {
          if (!preview.isStoredScript()) return { kind: "failed", reason: "invalid-script" };
          if (inOlderFormat(preview)) return { kind: "failed", reason: OLDER_FORMAT_REFUSED };
          const { title, rows } = preview.document();
          return {
            kind: "ready", title, beats: rows.length, pictures: preview.pictureReferences().required.length,
            join: (cancel, progress) => enterSharedScript(target, connected, cancel, progress, async () => ({
              token: credential, ...(credential !== token && { guestLinkToken: token }), ...seed
            }))
          };
        } finally { preview.close(); }
      } catch (error) {
        if (lifetime.aborted) return { kind: "failed", reason: "cancelled" };
        if (openingSignal?.aborted) return { kind: "failed", reason: "opening-pending" };
        if (error instanceof InvitationSnapshotError) return { kind: "failed", reason: error.reason };
        return { kind: "failed", reason: "relay-unreachable" };
      }
    },
    settled
  };
  return mountJoinDialog(ports, request, desktopHandoff);
}

let desktopDialog: ReturnType<typeof openJoinScreen> | undefined;
let invited = false;

export function arrivedByInvitation(): boolean {
  return invited || (typeof splitpageInvitation !== "undefined" && splitpageInvitation !== null);
}

export function openDesktopJoin(): void {
  if (desktopDialog && !desktopDialog.signal.aborted) return;
  desktopDialog = openJoinScreen(undefined, () => {}, () => {});
}

function openHandoffJoin(ids: SharedScriptIdentity | null, desktopHandoff?: string): void {
  desktopDialog?.dispose();
  const account = ids && accountOrigin(ids.deployment, rememberedAccountScope()) ? { kind: "account" as const, ...ids } : undefined;
  desktopDialog = openJoinScreen(account, () => {}, () => {}, desktopHandoff);
  // why: a beat link waiting on this join must not attach to a later, unrelated join of the same script
  const release = ids && sharedBeatRelease(ids);
  if (release) desktopDialog.signal.addEventListener("abort", release, { once: true });
}

export function openBeatLinkJoin(target: SharedBeatTarget): void {
  openHandoffJoin(target, desktopHandoffHref(target, target.beat) ?? undefined);
}

export function startInvitationEntry() {
  let connected = false, settled = false;
  const desktop = desktopPort();
  const lifetime = new AbortController();
  desktop?.onJoinHandoff?.((deployment, script) => {
    void startupReady()?.then(() => {
      if (!lifetime.signal.aborted) openHandoffJoin(readSharedScriptIdentity({ deployment, script }));
    }, () => {});
  });
  wireAccountScriptJoin(openHandoffJoin);
  const invitation = typeof splitpageInvitation !== "undefined" ? splitpageInvitation : null;
  if (typeof splitpageInvitation !== "undefined") splitpageInvitation = null;
  if (invitation !== null) invited = true;
  const browserDialog = invitation === null ? undefined : openJoinScreen({ kind: "browser", invitation },
    value => { connected = value; }, () => { settled = true; });
  return {
    hasInvitation: invitation !== null,
    status: () => ({ connected, settled }),
    dispose() {
      lifetime.abort();
      wireAccountScriptJoin(undefined);
      desktop?.onJoinHandoff?.(null);
      browserDialog?.dispose();
      desktopDialog?.dispose();
      desktopDialog = undefined;
    }
  };
}
