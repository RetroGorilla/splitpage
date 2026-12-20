import { createHash, createHmac, randomBytes, randomUUID, scrypt, timingSafeEqual } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { promisify } from "node:util";
import type { ScriptPermissions } from "../shared/collaboration-ownership.ts";
import type { ScriptJoinPolicy, ShareableRole, SharingChange, SharingPeople } from "../shared/collaboration-sharing.ts";
import { joinRefusal, mayAccessScript, MEMBERSHIP_GRANT } from "./policy.ts";
import { RelayError } from "./config.ts";
import type { ScriptAccessLevel, ScriptCredentialKind } from "./policy.ts";
import { MAX_DEVICE_CREDENTIALS_PER_SCRIPT } from "./storage.ts";

export type InvitationRole = "owner" | "guest" | "viewer";
type LinkPasswordKey = { salt: Uint8Array; key: Uint8Array };
const deriveKey = promisify(scrypt);
const OWNER_ACCOUNT_GRANT = "owner-account";

type AccountDevice = { accountId: string; deviceId: string; displayName: string };
type HostingDevice = AccountDevice & { canHost: boolean; maxScripts: number | null };
type HostingCreator = AccountDevice & { token: string; maxScripts: number };
type LegacyClaim ={ id: string; token: string; level: ScriptAccessLevel } | "claimed" | "not-hosting" | "hosting-limit";

export class HostedScriptLimit extends RelayError {}

export interface IssuedInvitation {
  readonly id: string;
  readonly token: string;
  readonly role: InvitationRole;
}

export interface CreatedScript {
  readonly scriptId: string;
  readonly owner?: IssuedInvitation;
  readonly guest?: IssuedInvitation;
  readonly passwordRequired?: true;
}

export interface ScriptSummary {
  readonly id: string;
  readonly status: "pending" | "active" | "deleted";
  readonly untouched: boolean;
}

export interface AuthenticatedInvitation {
  readonly id: string;
  readonly role: InvitationRole;
  readonly parentLinkId?: string;
  readonly accountBound?: true;
  readonly accountId?: string;
  readonly displayName?: string;
  readonly level: ScriptAccessLevel;
  readonly kind: ScriptCredentialKind;
}

export interface CreationRecord {
  readonly script: string;
  readonly contentHash: Uint8Array | null;
}

export type AbandonResult = "deleted" | "not-found" | "refused";
export type OwnerAuthResult = "allowed" | "already-deleted" | "unknown" | "forbidden" | "inactive";

export function tokenHash(token: string): Buffer {
  return createHash("sha256").update(token).digest();
}

function memberToken(deviceToken: string, id: string): string {
  return createHmac("sha256", deviceToken).update("splitpage:script-membership:").update(id).digest("base64url");
}

function hashesMatch(stored: unknown, candidate: Uint8Array): boolean {
  return stored instanceof Uint8Array && Buffer.compare(stored, candidate) === 0;
}

export function hostingCreator(device: HostingDevice, token: string,
  action: "script:create" | "script:claim" | "script:accept-transfer"): HostingCreator | undefined {
  if (!device.canHost || device.maxScripts === null || !mayAccessScript("hosting-account", action)) return;
  return { accountId: device.accountId, deviceId: device.deviceId, displayName: device.displayName, token, maxScripts: device.maxScripts };
}

function creationKey(id: string, accountId?: string): string {
  // why: public keys cannot contain colons, so existing operator keys stay in their original namespace.
  return accountId === undefined ? id : `account:${accountId}:${id}`;
}

export function scriptAccess(db: DatabaseSync, isConnected: (id: string) => boolean = () => false) {
  function principal(row: { access_level?: unknown; kind?: unknown }) {
    return { level: row.access_level as ScriptAccessLevel, kind: row.kind as ScriptCredentialKind };
  }

  const state = db.prepare("SELECT status, untouched, join_policy, owner_account_id FROM scripts WHERE name = ?");
  const bindingActive = `invitations.account_id IS NULL OR EXISTS (
    SELECT 1 FROM accounts
    JOIN account_devices d ON d.account_id = accounts.id
    WHERE accounts.id = invitations.account_id AND accounts.status = 'active'
      AND d.id = invitations.account_device_id AND d.revoked_at IS NULL
      AND CASE invitations.account_grant WHEN '${OWNER_ACCOUNT_GRANT}' THEN
        invitations.access_level = 'owner' AND EXISTS (
          SELECT 1 FROM scripts WHERE name = invitations.script AND owner_account_id = accounts.id
        )
      WHEN '${MEMBERSHIP_GRANT}' THEN EXISTS (
        SELECT 1 FROM script_members AS m WHERE m.script_id = invitations.script
          AND m.account_id = accounts.id AND m.access_level = invitations.access_level
      ) ELSE EXISTS (
        SELECT 1 FROM invitations grant WHERE grant.id = invitations.account_grant AND grant.script = invitations.script
          AND grant.account_id IS NULL AND grant.revoked = 0 AND grant.access_level = invitations.access_level
          AND (grant.kind <> 'link' OR NOT EXISTS (SELECT 1 FROM link_passwords WHERE script = grant.script))
      ) END
  ) AS binding_active`;
  const joinFields = `invitations.account_grant, coalesce(grant.kind, invitations.kind) AS grant_kind,
    coalesce(grant.approved_join, invitations.approved_join) AS approved_join`;
  const grantJoin = "LEFT JOIN invitations AS grant ON grant.id = invitations.account_grant";
  const match = db.prepare(`SELECT invitations.id, invitations.revoked, invitations.access_level, invitations.kind,
    invitations.revocation_reason, invitations.account_id, ${joinFields},
    (SELECT display_name FROM accounts WHERE id = invitations.account_id) AS display_name,
    CASE WHEN invitations.account_id IS NULL THEN invitations.parent_link ELSE
      (SELECT coalesce(grant.parent_link, grant.id) FROM invitations grant WHERE grant.id = invitations.account_grant)
    END AS parent_link, ${bindingActive} FROM invitations ${grantJoin} WHERE invitations.token_hash = ? AND invitations.script = ?`);
  const connection = db.prepare(`SELECT status, join_policy, invitations.script, invitations.revoked, invitations.access_level,
    invitations.kind, invitations.revocation_reason, ${joinFields}, link_passwords.script AS protected, ${bindingActive}
    FROM invitations ${grantJoin} JOIN scripts ON scripts.name = invitations.script
    LEFT JOIN link_passwords ON link_passwords.script = scripts.name WHERE invitations.id = ?`);
  const password = db.prepare("SELECT salt, key FROM link_passwords WHERE script = ?");
  const writePassword = db.prepare(`INSERT INTO link_passwords(script, salt, key) VALUES (?, ?, ?)
    ON CONFLICT(script) DO UPDATE SET salt = excluded.salt, key = excluded.key`);
  const erasePassword = db.prepare("DELETE FROM link_passwords WHERE script = ?");
  const register = db.prepare("INSERT INTO scripts (name, status, untouched, owner_account_id) VALUES (?, ?, ?, ?)");
  const hostedCount = db.prepare("SELECT count(*) AS total FROM scripts WHERE owner_account_id = ? AND status IN ('pending', 'active')");
  const issueRow = db.prepare(`INSERT INTO invitations (id, script, label, token_hash, role, creation_id, kind, parent_link, access_level, approved_join, link_token)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
  const memberCredential = db.prepare(`SELECT id, token_hash FROM invitations
    WHERE account_id = ? AND account_device_id = ? AND script = ? AND access_level = ?
      AND account_grant = ? AND revoked = 0 ORDER BY rowid DESC LIMIT 1`);
  const replaceAccountCredential = db.prepare(`DELETE FROM invitations
    WHERE account_id = ? AND account_device_id = ? AND script = ? AND (? = 0 OR revoked = 1)`);
  const issueAccountCredential = db.prepare(`INSERT INTO invitations
    (id, script, label, token_hash, role, access_level, account_id, account_device_id, account_grant, creation_id)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
  const revoke = db.prepare(`UPDATE invitations SET revoked = 1, link_token = NULL,
    revocation_reason = CASE WHEN kind = 'device' THEN 'access-removed' END
    WHERE id = ? OR parent_link = ? OR account_grant IN (SELECT id FROM invitations WHERE id = ? OR parent_link = ?)`);
  const revokeCreation = db.prepare(`UPDATE invitations SET revoked = 1, link_token = NULL
    WHERE script = ? AND creation_id = ? AND revoked = 0`);
  const revokeGuests = db.prepare(`UPDATE invitations SET revoked = 1, link_token = NULL,
    revocation_reason = CASE WHEN kind IN ('link', 'device') THEN 'access-removed' ELSE NULL END
    WHERE script = ? AND role = 'guest' AND account_grant IS NOT '${MEMBERSHIP_GRANT}'
      AND (revoked = 0 OR revocation_reason = 'password-changed')`);
  const revokeDevices = db.prepare(`UPDATE invitations SET revoked = 1, revocation_reason = 'password-changed'
    WHERE script = ? AND kind = 'device' AND revoked = 0`);
  const revokeLinkGrants = db.prepare(`UPDATE invitations SET revoked = 1, revocation_reason = 'access-removed'
    WHERE script = ? AND revoked = 0 AND account_grant IN
      (SELECT id FROM invitations WHERE script = ? AND kind IN ('device', 'link'))`);
  const deviceRows = db.prepare(`SELECT id FROM invitations WHERE script = ? AND kind = 'device'
    ORDER BY CASE WHEN revoked = 0 THEN 2 WHEN revocation_reason = 'password-changed' THEN 1 ELSE 0 END, rowid`);
  const accountChildren = db.prepare("SELECT id FROM invitations WHERE account_grant = ? AND revoked = 0");
  const pruneDevice = db.prepare("DELETE FROM invitations WHERE id = ? AND kind = 'device'");
  const revokeAll = db.prepare("UPDATE invitations SET revoked = 1, link_token = NULL WHERE script = ? AND revoked = 0");
  const readableLink = db.prepare(`SELECT link_token FROM invitations
    WHERE script = ? AND link_token IS NOT NULL ORDER BY rowid DESC LIMIT 1`);
  const keepLinkToken = db.prepare("UPDATE invitations SET link_token = ? WHERE id = ?");
  const clearLinkTokens = db.prepare("UPDATE invitations SET link_token = NULL WHERE script = ? AND link_token IS NOT NULL");
  const clearUntouched = db.prepare("UPDATE scripts SET untouched = 0 WHERE name = ? AND untouched = 1");
  const claimOwner = db.prepare(`UPDATE scripts SET owner_account_id = ?, untouched = 0
    WHERE name = ? AND status = 'active' AND owner_account_id IS NULL`);
  const legacyOwners = "SELECT id FROM invitations WHERE script = ?1 AND account_id IS NULL AND access_level = 'owner'";
  const retireLegacyOwners = db.prepare(`UPDATE invitations SET revoked = 1, revocation_reason = 'access-removed'
    WHERE script = ?1 AND revoked = 0 AND (id IN (${legacyOwners}) OR parent_link IN (${legacyOwners})
      OR account_grant IN (${legacyOwners}))`);
  const switches = db.prepare("SELECT editors_can_name, editors_can_restore FROM scripts WHERE name = ?");
  const writeSwitches = db.prepare(`UPDATE scripts SET editors_can_name = coalesce(?, editors_can_name),
    editors_can_restore = coalesce(?, editors_can_restore) WHERE name = ?`);
  const revokeOffers = db.prepare(`UPDATE transfer_offers SET status = 'revoked', resolved_at = ?
    WHERE script_id = ? AND status = 'pending'`);
  const remove = db.prepare("UPDATE scripts SET status = 'deleted', untouched = 0, deleted_at = ? WHERE name = ? AND status <> 'deleted'");
  const removeUntouched = db.prepare("UPDATE scripts SET status = 'deleted', untouched = 0, deleted_at = ? WHERE name = ? AND status = 'active' AND untouched = 1");
  const removeDocument = db.prepare("DELETE FROM documents WHERE name = ?");
  const retireVersions = db.prepare("UPDATE versions SET status = 'retired' WHERE script = ? AND status <> 'retired'");
  const creation = db.prepare(`SELECT c.script, c.content_hash, s.status, s.untouched, s.owner_account_id
    FROM creations c JOIN scripts s ON s.name = c.script WHERE c.id = ?`);
  const recordCreation = db.prepare("INSERT INTO creations (id, script, content_hash) VALUES (?, ?, ?)");
  const initialize = db.prepare("INSERT INTO documents (name, state, version_generation) VALUES (?, ?, 1)");
  const activate = db.prepare("UPDATE scripts SET status = 'active' WHERE name = ?");
  const list = db.prepare("SELECT id, label, access_level, revoked FROM invitations WHERE script = ? ORDER BY id");
  const listScriptsQuery = db.prepare("SELECT name, status, untouched FROM scripts ORDER BY name");

  const member = db.prepare("SELECT access_level FROM script_members WHERE script_id = ? AND account_id = ?");
  const members = db.prepare(`SELECT a.id AS account_id, a.display_name, 'owner' AS access_level
    FROM scripts s JOIN accounts a ON a.id = s.owner_account_id WHERE s.name = ?1
    UNION ALL
    SELECT a.id, a.display_name, m.access_level
    FROM script_members m JOIN accounts a ON a.id = m.account_id JOIN scripts s ON s.name = m.script_id
    WHERE s.name = ?1 AND a.id IS NOT s.owner_account_id
    ORDER BY display_name, account_id`);
  const putMember = db.prepare(`INSERT INTO script_members(script_id, account_id, access_level, added_at, updated_at)
    SELECT ?, id, ?, ?, ? FROM accounts WHERE id = ? AND status = 'active'
    ON CONFLICT(script_id, account_id) DO UPDATE SET access_level = excluded.access_level, updated_at = excluded.updated_at
    WHERE script_members.access_level <> 'owner'`);
  const removeMember = db.prepare("DELETE FROM script_members WHERE script_id = ? AND account_id = ? AND access_level <> 'owner'");
  const revokeMember = db.prepare(`UPDATE invitations SET revoked = 1, revocation_reason = 'access-removed'
    WHERE script = ? AND account_id = ? AND revoked = 0`);
  const setPolicy = db.prepare("UPDATE scripts SET join_policy = ? WHERE name = ? AND join_policy <> ?");
  const pruneRequests = db.prepare("DELETE FROM join_requests WHERE script_id = ? AND expires_at <= ?");
  const expireRequests = db.prepare(`UPDATE join_requests SET status = 'expired', resolved_at = ?
    WHERE script_id = ? AND status = 'pending'`);
  const usedRequestToken = db.prepare("SELECT 1 FROM join_requests WHERE token_hash = ?");
  const usedInvitationToken = db.prepare("SELECT 1 FROM invitations WHERE token_hash = ?");
  const requestByToken = db.prepare(`SELECT status, approved_invitation_id FROM join_requests
    WHERE token_hash = ? AND script_id = ? AND expires_at > ?`);
  const requestById = db.prepare(`SELECT status, link_invitation_id, token_hash, display_name, approved_access_level FROM join_requests
    WHERE id = ? AND script_id = ? AND expires_at > ?`);
  const pendingRequests = db.prepare(`SELECT id, display_name FROM join_requests
    WHERE script_id = ? AND status = 'pending' AND expires_at > ? ORDER BY created_at, id`);
  const requestCount = db.prepare(`SELECT count(*) AS total, count(*) FILTER (WHERE status = 'pending') AS pending
    FROM join_requests WHERE script_id = ?`);
  const addRequest = db.prepare(`INSERT INTO join_requests
    (id, script_id, link_invitation_id, token_hash, display_name, requested_access_level, status, created_at, expires_at)
    VALUES (?, ?, ?, ?, ?, 'editor', 'pending', ?, ?)`);
  const resolveRequest = db.prepare(`UPDATE join_requests SET status = ?, resolved_at = ?, approved_invitation_id = ?, approved_access_level = ? WHERE id = ?`);
  const activeParent = db.prepare("SELECT 1 FROM invitations WHERE id = ? AND script = ? AND kind = 'link' AND revoked = 0");

  function transaction<T>(run: () => T): T {
    db.exec("BEGIN IMMEDIATE");
    try {
      const result = run();
      db.exec("COMMIT");
      return result;
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
  }

  function makeDeviceRoom(name: string): boolean {
    const devices = deviceRows.all(name);
    const excess = devices.length - MAX_DEVICE_CREDENTIALS_PER_SCRIPT + 1;
    if (excess <= 0) return true;
    const evictable = devices.map(row => String(row.id)).filter(id =>
      !isConnected(id) && !accountChildren.all(id).some(child => isConnected(String(child.id)))).slice(0, excess);
    if (evictable.length < excess) return false;
    for (const id of evictable) pruneDevice.run(id);
    return true;
  }

  function mintInvitation(name: string, label: string, role: InvitationRole, creationId: string | null,
    kind: ScriptCredentialKind = "invitation", parentLink: string | null = null): IssuedInvitation {
    const id = randomUUID();
    const token = randomBytes(32).toString("base64url");
    const level = role === "guest" ? "editor" : role;
    issueRow.run(id, name, label, tokenHash(token), role === "viewer" ? "guest" : role, creationId, kind, parentLink, level, 0,
      kind === "link" ? token : null);
    return { id, token, role };
  }

  function findCreation(creationId: string, accountId?: string): CreationRecord | undefined {
    const row = creation.get(creationKey(creationId, accountId));
    if (!row || typeof row.script !== "string") return undefined;
    return {
      script: row.script,
      contentHash: row.content_hash instanceof Uint8Array ? row.content_hash : null
    };
  }

  function readPassword(name: string): LinkPasswordKey | undefined {
    const row = password.get(name);
    if (row?.salt instanceof Uint8Array && row.key instanceof Uint8Array) return { salt: row.salt, key: row.key };
    return undefined;
  }

  async function passwordKey(value: string, salt: Uint8Array): Promise<Uint8Array> {
    return await deriveKey(value, salt, 32) as Buffer;
  }

  function entryRefusal(row: NonNullable<ReturnType<typeof match.get>>, policy: ScriptJoinPolicy, protectedLink: boolean) {
    return joinRefusal(principal(row), policy, protectedLink, row.account_grant === MEMBERSHIP_GRANT,
      row.approved_join === 1, row.grant_kind === "link" || row.grant_kind === "device");
  }

  function refusal(id: string, action = "connect", name?: string) {
    const row = connection.get(id);
    if (!row || row.status !== "active" || (name !== undefined && row.script !== name)) return "access-removed";
    if (row.revoked) return row.revocation_reason === "password-changed" ? "password-changed" : "access-removed";
    if (!row.binding_active) return "access-removed";
    const entry = entryRefusal(row, row.join_policy as ScriptJoinPolicy, row.protected !== null);
    return (entry === "awaiting-approval" ? "access-removed" : entry) ?? (mayAccessScript(principal(row), action) ? null : "permission-denied");
  }

  function activeLinkId(name: string, token: string): string | null {
    const invitation = match.get(tokenHash(token), name);
    return invitation && mayAccessScript(principal(invitation), "password:exchange") &&
      invitation.revoked === 0 && state.get(name)?.status === "active"
      ? String(invitation.id) : null;
  }

  function permissions(name: string): ScriptPermissions {
    const row = switches.get(name);
    return { editorsCanName: row?.editors_can_name === 1, editorsCanRestore: row?.editors_can_restore === 1 };
  }

  function can(name: string, invitation: AuthenticatedInvitation, action: string): boolean {
    return mayAccessScript(invitation, action, action === "history:name" || action === "history:restore" ? permissions(name) : {});
  }

  function canManage(invitation: ReturnType<typeof match.get>, action = "owner:manage"): boolean {
    return !!invitation?.binding_active && !invitation.revoked && mayAccessScript(principal(invitation), action);
  }

  function joinPolicy(name: string): ScriptJoinPolicy {
    return state.get(name)?.join_policy as ScriptJoinPolicy;
  }

  function joinStatus(name: string, hash: Uint8Array) {
    if (state.get(name)?.status !== "active") return "expired";
    const request = requestByToken.get(hash, name, Date.now());
    if (request?.status === "approved") {
      return typeof request.approved_invitation_id === "string" && !refusal(request.approved_invitation_id) ? "approved" : "expired";
    }
    if (request?.status === "pending" && joinPolicy(name) === "approval") return "awaiting-approval";
    return request?.status === "declined" ? "declined" : "expired";
  }

  function requestJoin(name: string, token: string, applicant: { token: string; displayName: string }) {
    const parent = activeLinkId(name, token);
    if (!parent || !mayAccessScript({ kind: "link", level: "editor" }, "approval:request", { joinPolicy: joinPolicy(name) })) {
      return { kind: "invalid-link" } as const;
    }
    const hash = tokenHash(applicant.token);
    const now = Date.now();
    pruneRequests.run(name, now);
    if (!requestByToken.get(hash, name, now)) {
      if (usedInvitationToken.get(hash) || usedRequestToken.get(hash)) return { kind: "invalid-link" } as const;
      const counts = requestCount.get(name);
      if (Number(counts?.total) >= 128 || Number(counts?.pending) >= 32) return { kind: "request-limit" } as const;
      addRequest.run(randomUUID(), name, parent, hash, applicant.displayName, now, now + 86_400_000);
      clearUntouched.run(name);
    }
    return { kind: "requested", status: joinStatus(name, hash) } as const;
  }

  function resolve(name: string, id: string, level: ShareableRole | null) {
    const now = Date.now();
    const pending = requestById.get(id, name, now);
    if (!pending || pending.status === "expired") return false;
    if (pending.status === "declined") return level === null;
    if (pending.status === "approved") return pending.approved_access_level === level;
    if (joinPolicy(name) !== "approval" || typeof pending.link_invitation_id !== "string" ||
        !activeParent.get(pending.link_invitation_id, name)) return false;
    if (level === null) {
      resolveRequest.run("declined", now, null, null, id);
      return true;
    }
    if (typeof pending.display_name !== "string" || !(pending.token_hash instanceof Uint8Array) || !makeDeviceRoom(name)) return false;
    const credential = randomUUID();
    issueRow.run(credential, name, pending.display_name, pending.token_hash, "guest", null, "device",
      pending.link_invitation_id, level, 1, null);
    resolveRequest.run("approved", now, credential, level, id);
    return true;
  }

  function membershipLevel(name: string, accountId: string): ScriptAccessLevel | undefined {
    const script = state.get(name);
    if (script?.status !== "active") return;
    if (script.owner_account_id === accountId) return "owner";
    const level = member.get(name, accountId)?.access_level as ScriptAccessLevel | undefined;
    if (level && mayAccessScript({ level, kind: "invitation" }, "connect")) return level;
  }

  function mintAccountCredential(name: string, account: AccountDevice, level: ScriptAccessLevel,
    grantId: string, deviceToken: string, creationId: string | null = null) {
    const id = randomUUID();
    const token = grantId === MEMBERSHIP_GRANT || grantId === OWNER_ACCOUNT_GRANT
      ? memberToken(deviceToken, id) : randomBytes(32).toString("base64url");
    issueAccountCredential.run(id, name, account.displayName, tokenHash(token), level === "owner" ? "owner" : "guest",
      level, account.accountId, account.deviceId, grantId, creationId);
    return { id, token, level };
  }

  function hasHostingSlot(creator: HostingCreator): boolean {
    return Number(hostedCount.get(creator.accountId)?.total) < creator.maxScripts;
  }

  function issueForAccount(name: string, proof: string | undefined, deviceToken: string, account: AccountDevice) {
    const script = state.get(name);
    if (script?.status !== "active") return;
    const { accountId, deviceId } = account;
    let level = membershipLevel(name, accountId);
    let grantId = script.owner_account_id === accountId ? OWNER_ACCOUNT_GRANT : MEMBERSHIP_GRANT;
    if (!level) {
      const grant = proof ? match.get(tokenHash(proof), name) : undefined;
      if (typeof grant?.id !== "string" || grant.account_id !== null || grant.revoked || script.join_policy === "members" ||
          entryRefusal(grant, script.join_policy as ScriptJoinPolicy, !!readPassword(name)) ||
          !mayAccessScript(principal(grant), "connect")) return;
      level = principal(grant).level;
      grantId = grant.id;
    }
    const isMember = grantId === MEMBERSHIP_GRANT || grantId === OWNER_ACCOUNT_GRANT;
    if (isMember) {
      const existing = memberCredential.get(accountId, deviceId, name, level, grantId);
      if (typeof existing?.id === "string") {
        const token = memberToken(deviceToken, existing.id);
        if (hashesMatch(existing.token_hash, tokenHash(token))) {
          clearUntouched.run(name);
          return { id: existing.id, token, level };
        }
      }
    }
    // why: a preview must preserve older randomly issued member credentials as well as repeatable ones.
    replaceAccountCredential.run(accountId, deviceId, name, isMember ? 1 : 0);
    clearUntouched.run(name);
    return mintAccountCredential(name, account, level, grantId, deviceToken);
  }

  function claimLegacy(name: string, proof: string, deviceToken: string, device: HostingDevice): LegacyClaim | undefined {
    const script = state.get(name);
    if (script?.status !== "active") return;
    if (script.owner_account_id === device.accountId) return issueForAccount(name, undefined, deviceToken, device);
    if (script.owner_account_id !== null) return "claimed";
    const legacy = match.get(tokenHash(proof), name);
    if (legacy?.account_id !== null || !canManage(legacy)) return;
    const creator = hostingCreator(device, deviceToken, "script:claim");
    if (!creator) return "not-hosting";
    if (!hasHostingSlot(creator)) return "hosting-limit";
    if (claimOwner.run(device.accountId, name).changes !== 1) return;
    retireLegacyOwners.run(name);
    return issueForAccount(name, undefined, deviceToken, device);
  }

  function creationInvitations(name: string, key: string, creator: HostingCreator | undefined, passwordRequired: boolean): CreatedScript {
    let owner: IssuedInvitation;
    if (creator) {
      const { id, token } = mintAccountCredential(name, creator, "owner", OWNER_ACCOUNT_GRANT, creator.token, key);
      owner = { id, token, role: "owner" };
    } else {
      owner = mintInvitation(name, "Owner", "owner", key);
    }
    const guest = mintInvitation(name, "Guest", "guest", key, "link");
    return { scriptId: name, owner, guest, ...(passwordRequired && { passwordRequired: true }) };
  }

  const transfers = new Set<{ id: string; action: string; abort: () => void }>();

  return {
    watchTransfer(id: string, action: string, abort: () => void) {
      const transfer = { id, action, abort };
      transfers.add(transfer);
      return () => { transfers.delete(transfer); };
    },
    closeRemovedTransfers() {
      for (const transfer of transfers) {
        if (refusal(transfer.id, transfer.action)) transfer.abort();
      }
    },
    can,
    joinPolicy,
    membershipLevel,
    joinStatus: (name: string, token: string) => joinStatus(name, tokenHash(token)),
    submitJoin: (name: string, token: string, applicant: { token: string; displayName: string }) =>
      transaction(() => readPassword(name) ? { kind: "stale-password" } as const : requestJoin(name, token, applicant)),
    sharingPeople(name: string): SharingPeople {
      return {
        policy: joinPolicy(name),
        members: members.all(name).map(row => ({
          accountId: String(row.account_id), displayName: String(row.display_name), level: row.access_level as ScriptAccessLevel
        })),
        requests: pendingRequests.all(name, Date.now()).map(row => ({ id: String(row.id), displayName: String(row.display_name) }))
      };
    },
    changeSharing(name: string, token: string | null, change: SharingChange): boolean {
      return transaction(() => {
        const script = state.get(name);
        const allowed = token === null ? mayAccessScript("operator", "sharing:manage")
          : canManage(match.get(tokenHash(token), name), "sharing:manage");
        if (!allowed || script?.status !== "active") return false;
        if (change[0] === "policy") {
          if (setPolicy.run(change[1], name, change[1]).changes) {
            expireRequests.run(Date.now(), name);
            clearUntouched.run(name);
          }
          return true;
        }
        const [operation, id, level] = change;
        if (operation === "request") {
          if (!resolve(name, id, level)) return false;
          clearUntouched.run(name);
          return true;
        }
        const current = member.get(name, id)?.access_level;
        if (current === "owner" || script.owner_account_id === id) return false;
        if (current === level) return true;
        const now = Date.now();
        if (level !== null && !putMember.run(name, level, now, now, id).changes) return false;
        if (level === null && !removeMember.run(name, id).changes) return true;
        revokeMember.run(name, id);
        clearUntouched.run(name);
        return true;
      });
    },
    issueForAccount,
    claimLegacy,
    findCreation,
    async create(creationId: string, bytes: Uint8Array, contentHash: Uint8Array, value?: string,
      resolveCreator?: () => HostingCreator): Promise<CreatedScript> {
      const known = findCreation(creationId, resolveCreator?.().accountId);
      let salt = (known && readPassword(known.script)?.salt) ?? randomBytes(32);
      for (;;) {
        const key = value === undefined ? undefined : await passwordKey(value, salt);
        const result = transaction(() => {
          const creator = resolveCreator?.();
          const ownerAccountId = creator?.accountId ?? null;
          const id = creationKey(creationId, creator?.accountId);
          const existing = creation.get(id);
          if (existing && typeof existing.script === "string") {
            if (!hashesMatch(existing.content_hash, contentHash)) throw new RelayError("Creation id was already used with different content.");
            const stored = readPassword(existing.script);
            // why: a concurrent creation may set the salt while password derivation runs outside the write transaction.
            if (stored && key && !hashesMatch(stored.salt, salt)) return { salt: stored.salt };
            const samePassword = stored && key ? timingSafeEqual(stored.key, key) : !stored && !key;
            if (!samePassword) throw new RelayError("Creation id was already used with different content.");
            if (existing.status !== "active" || existing.untouched !== 1 ||
                existing.owner_account_id !== ownerAccountId) return { scriptId: existing.script };
            revokeCreation.run(existing.script, id);
            return creationInvitations(existing.script, id, creator, !!stored);
          }
          if (creator && !hasHostingSlot(creator)) {
            throw new HostedScriptLimit("The account has reached its hosted script limit.");
          }
          const name = randomUUID();
          register.run(name, "pending", 1, ownerAccountId);
          recordCreation.run(id, name, contentHash);
          initialize.run(name, bytes);
          if (key) writePassword.run(name, salt, key);
          activate.run(name);
          return creationInvitations(name, id, creator, !!key);
        });
        if ("scriptId" in result) return result;
        salt = result.salt;
      }
    },
    abandon(creationId: string, creatorAccount?: () => string): AbandonResult {
      return transaction(() => {
        const accountId = creatorAccount?.();
        const row = creation.get(creationKey(creationId, accountId));
        if (!row || typeof row.script !== "string") return "not-found";
        if (row.status !== "active" || row.untouched !== 1 || row.owner_account_id !== (accountId ?? null)) return "refused";
        removeUntouched.run(Date.now(), row.script);
        revokeOffers.run(Date.now(), row.script);
        erasePassword.run(row.script);
        revokeAll.run(row.script);
        removeDocument.run(row.script);
        retireVersions.run(row.script);
        return "deleted";
      });
    },
    listScripts(): ScriptSummary[] {
      return listScriptsQuery.all().map(({ name, status, untouched }) => ({
        id: String(name),
        status: status as ScriptSummary["status"],
        untouched: untouched === 1
      }));
    },
    list(name: string) {
      if (!state.get(name)) return undefined;
      return list.all(name).map(({ id, label, access_level, revoked }) => ({
        id: String(id),
        label: String(label),
        role: (access_level === "editor" ? "guest" : access_level) as InvitationRole,
        state: revoked ? "revoked" : "active"
      }));
    },
    register(name: string, status: "pending" | "active"): void {
      register.run(name, status, 0, null);
    },
    authenticate(name: string, token: string, markUsed = true, action = "connect"): AuthenticatedInvitation {
      let result: AuthenticatedInvitation | undefined;
      let failure: { reason: string } | undefined;
      db.exec("BEGIN IMMEDIATE");
      try {
        const script = state.get(name);
        const status = script?.status;
        if (!script || status !== "active") {
          failure = { reason: status === "pending" ? "script-pending" : status === "deleted" ? "script-deleted" : "script-unknown" };
        } else {
          const invitation = match.get(tokenHash(token), name);
          if (!invitation) {
            const reason = joinStatus(name, tokenHash(token));
            failure = { reason: reason === "awaiting-approval" ? reason : "permission-denied" };
          }
          else if (invitation.revoked) failure = { reason: String(invitation.revocation_reason ?? "invitation-revoked") };
          else if (!invitation.binding_active) failure = { reason: "access-removed" };
          else {
            const reason = entryRefusal(invitation, script.join_policy as ScriptJoinPolicy, !!password.get(name));
            if (reason) {
              failure = { reason: invitation.kind === "link" && reason === "access-removed" ? "members-only"
                : invitation.kind !== "link" && reason === "awaiting-approval" ? "access-removed" : reason };
            }
          }
          if (!failure && invitation) {
            const credential = principal(invitation);
            const authenticated: AuthenticatedInvitation = {
              ...credential, id: String(invitation.id), role: credential.level === "editor" ? "guest" : credential.level,
              ...(typeof invitation.parent_link === "string" && { parentLinkId: invitation.parent_link }),
              ...(typeof invitation.account_id === "string" && { accountBound: true, accountId: invitation.account_id }),
              ...(typeof invitation.display_name === "string" && { displayName: invitation.display_name })
            };
            if (can(name, authenticated, action)) {
              if (markUsed) clearUntouched.run(name);
              result = authenticated;
            }
          }
        }
        db.exec("COMMIT");
      } catch (error) {
        db.exec("ROLLBACK");
        throw error;
      }
      if (failure || !result) throw failure ?? { reason: "permission-denied" };
      return result;
    },
    authorizeOwner(name: string, token: string, allowDeleted: boolean): OwnerAuthResult {
      let outcome: OwnerAuthResult;
      db.exec("BEGIN IMMEDIATE");
      try {
        const invitation = match.get(tokenHash(token), name);
        if (!invitation) {
          outcome = "unknown";
        } else if (!canManage(invitation)) {
          outcome = "forbidden";
        } else {
          const status = state.get(name)?.status;
          if (status === "active") {
            clearUntouched.run(name);
            outcome = "allowed";
          } else if (allowDeleted && status === "deleted") {
            outcome = "already-deleted";
          } else {
            outcome = "inactive";
          }
        }
        db.exec("COMMIT");
      } catch (error) {
        db.exec("ROLLBACK");
        throw error;
      }
      return outcome;
    },
    refusal,
    activeLink(name: string, token: string): boolean {
      return activeLinkId(name, token) !== null;
    },
    linkToken(name: string): string | null {
      const stored = readableLink.get(name)?.link_token;
      return typeof stored === "string" ? stored : null;
    },
    registerLink(name: string, token: string | null, link: string): boolean {
      return transaction(() => {
        const allowed = token === null ? mayAccessScript("operator", "owner:manage") : canManage(match.get(tokenHash(token), name));
        const active = allowed ? activeLinkId(name, link) : null;
        return active !== null && keepLinkToken.run(link, active).changes === 1;
      });
    },
    hasPassword(name: string): boolean {
      return password.get(name) !== undefined;
    },
    async exchange(name: string, token: string, value: string, stored: LinkPasswordKey,
      applicant?: { token: string; displayName: string }) {
      const key = await passwordKey(value, stored.salt);
      db.exec("BEGIN IMMEDIATE");
      try {
        const parent = activeLinkId(name, token);
        const samePassword = parent && hashesMatch(readPassword(name)?.salt, stored.salt);
        if (!samePassword || !timingSafeEqual(stored.key, key)) {
          db.exec("COMMIT");
          return { kind: parent ? samePassword ? "wrong-password" : "stale-password" : "invalid-link" } as const;
        }
        const policy = joinPolicy(name);
        if (policy !== "link") {
          const result = policy === "members" ? { kind: "invalid-link" } as const
            : applicant ? requestJoin(name, token, applicant) : { kind: "approval-required" } as const;
          db.exec("COMMIT");
          return result;
        }
        if (applicant) {
          db.exec("COMMIT");
          return { kind: "invalid-link" } as const;
        }
        if (!makeDeviceRoom(name)) {
          db.exec("COMMIT");
          return { kind: "device-limit" } as const;
        }
        clearUntouched.run(name);
        const device = mintInvitation(name, "Guest device", "guest", null, "device", parent);
        db.exec("COMMIT");
        return { kind: "exchanged", token: device.token } as const;
      } catch (error) {
        db.exec("ROLLBACK");
        throw error;
      }
    },
    readPassword,
    async changePassword(name: string, token: string | null, value: string | null): Promise<boolean> {
      const salt = randomBytes(32);
      const key = value === null ? null : await passwordKey(value, salt);
      db.exec("BEGIN IMMEDIATE");
      try {
        const invitation = token === null ? null : match.get(tokenHash(token), name);
        const allowed = state.get(name)?.status === "active"
          && (token === null ? mayAccessScript("operator", "owner:manage") : canManage(invitation ?? undefined));
        if (allowed) {
          if (key) writePassword.run(name, salt, key);
          else erasePassword.run(name);
          expireRequests.run(Date.now(), name);
          revokeDevices.run(name);
          revokeLinkGrants.run(name, name);
          clearUntouched.run(name);
        }
        db.exec("COMMIT");
        return allowed;
      } catch (error) {
        db.exec("ROLLBACK");
        throw error;
      }
    },
    permissions,
    setPermissions(name: string, token: string | null, change: Partial<ScriptPermissions>): boolean {
      return transaction(() => {
        const invitation = token === null ? null : match.get(tokenHash(token), name);
        const permitted = state.get(name)?.status === "active"
          && (token === null ? mayAccessScript("operator", "owner:manage") : canManage(invitation ?? undefined));
        if (permitted) {
          const flag = (value: boolean | undefined) => value === undefined ? null : value ? 1 : 0;
          writeSwitches.run(flag(change.editorsCanName), flag(change.editorsCanRestore), name);
          clearUntouched.run(name);
        }
        return permitted;
      });
    },
    manages(name: string, token: string | null): boolean {
      return token === null ? mayAccessScript("operator", "owner:manage") : canManage(match.get(tokenHash(token), name));
    },
    hasHostingSlot,
    issue(name: string, label: string, role: InvitationRole): IssuedInvitation {
      let issued: IssuedInvitation | undefined;
      let inactive = false;
      db.exec("BEGIN IMMEDIATE");
      try {
        const script = state.get(name);
        if (script?.status !== "active") {
          inactive = true;
        } else {
          if (role === "owner" && script.owner_account_id !== null) throw new RelayError("Script already has an owner account.");
          clearUntouched.run(name);
          issued = mintInvitation(name, label, role, null);
        }
        db.exec("COMMIT");
      } catch (error) {
        db.exec("ROLLBACK");
        throw error;
      }
      if (inactive || !issued) throw new RelayError("Script is not active.");
      return issued;
    },
    resetGuests(name: string): IssuedInvitation | undefined {
      let issued: IssuedInvitation | undefined;
      let inactive = false;
      db.exec("BEGIN IMMEDIATE");
      try {
        const row = state.get(name);
        if (row) {
          if (row.status !== "active") {
            inactive = true;
          } else {
            expireRequests.run(Date.now(), name);
            revokeGuests.run(name);
            clearUntouched.run(name);
            issued = mintInvitation(name, "Guest", "guest", null, "link");
          }
        }
        db.exec("COMMIT");
      } catch (error) {
        db.exec("ROLLBACK");
        throw error;
      }
      if (inactive) throw new RelayError("Script is not active.");
      return issued;
    },
    revoke(id: string): boolean {
      return transaction(() => {
        db.prepare(`UPDATE join_requests SET status = 'expired', resolved_at = ?
          WHERE link_invitation_id = ? AND status = 'pending'`).run(Date.now(), id);
        return revoke.run(id, id, id, id).changes !== 0;
      });
    },
    deleteScript(name: string): boolean {
      db.exec("BEGIN IMMEDIATE");
      try {
        const changed = remove.run(Date.now(), name).changes !== 0;
        if (changed) {
          expireRequests.run(Date.now(), name);
          revokeOffers.run(Date.now(), name);
          erasePassword.run(name);
          clearLinkTokens.run(name);
          retireVersions.run(name);
        }
        const deleted = changed || state.get(name)?.status === "deleted";
        db.exec("COMMIT");
        return deleted;
      } catch (error) {
        db.exec("ROLLBACK");
        throw error;
      }
    }
  };
}
