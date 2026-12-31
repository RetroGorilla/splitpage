import { randomBytes, randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { tokenHash, transaction } from "./access.ts";
import type { scriptAccess } from "./access.ts";
import { accountScripts } from "./account-scripts.ts";
import { ownershipTransfers } from "./transfer.ts";

const ENROLMENT_MS = 10 * 60 * 1000;
const MAX_ACTIVE_ENROLMENTS = 8;

export function relayAccounts(
  db: DatabaseSync,
  access: Pick<ReturnType<typeof scriptAccess>, "issueForAccount" | "leave" | "membershipLevel" | "claimLegacy" | "manages" | "hasHostingSlot">,
  transfers: Pick<ReturnType<typeof ownershipTransfers>, "received" | "accept" | "decline"> = ownershipTransfers(db, access),
  openDocument: Parameters<typeof accountScripts>[1] = () => undefined
) {
  const scriptsOf = accountScripts(db, openDocument);
  const insertAccount = db.prepare("INSERT INTO accounts (id, display_name, created_at) VALUES (?, ?, ?)");
  const listAccounts = db.prepare(`SELECT id AS accountId, display_name AS displayName, status,
    can_host AS canHost, max_scripts AS maxScripts, created_at AS createdAt, disabled_at AS disabledAt
    FROM accounts ORDER BY created_at, id`);
  const accountStatus = db.prepare("SELECT status FROM accounts WHERE id = ?");
  const updateStatus = db.prepare("UPDATE accounts SET status = ?, disabled_at = ? WHERE id = ?");
  const updateHosting = db.prepare("UPDATE accounts SET can_host = ?, max_scripts = ? WHERE id = ?");
  const insertCode = db.prepare(`INSERT INTO account_enrolments
    (id, account_id, code_hash, created_by_device_id, expires_at) VALUES (?, ?, ?, ?, ?)`);
  const pruneCodes = db.prepare(`DELETE FROM account_enrolments
    WHERE account_id = ? AND (expires_at <= ? OR used_at IS NOT NULL OR revoked_at IS NOT NULL)`);
  const activeCodes = db.prepare("SELECT count(*) AS total FROM account_enrolments WHERE account_id = ?");
  const findEnrolment = db.prepare(`SELECT e.id, a.id AS accountId, a.display_name AS displayName
    FROM account_enrolments e JOIN accounts a ON a.id = e.account_id
    WHERE e.code_hash = ? AND e.used_at IS NULL AND e.revoked_at IS NULL AND e.expires_at > ? AND a.status = 'active'`);
  const useEnrolment = db.prepare("UPDATE account_enrolments SET used_at = ? WHERE id = ?");
  const insertDevice = db.prepare(`INSERT INTO account_devices
    (id, account_id, token_hash, label, created_at, last_seen_at) VALUES (?, ?, ?, ?, ?, ?)`);
  const findDevice = db.prepare(`SELECT d.id AS deviceId, a.id AS accountId, a.display_name AS displayName,
    a.can_host AS canHost, CASE WHEN a.max_scripts <= ${Number.MAX_SAFE_INTEGER} THEN a.max_scripts END AS maxScripts
    FROM account_devices d JOIN accounts a ON a.id = d.account_id
    WHERE d.token_hash = ? AND d.revoked_at IS NULL AND a.status = 'active'`);
  const listDevices = db.prepare(`SELECT id AS deviceId, label, created_at AS createdAt, last_seen_at AS lastSeenAt, revoked_at AS revokedAt
    FROM account_devices WHERE account_id = ? ORDER BY created_at, id`);
  const seen = db.prepare("UPDATE account_devices SET last_seen_at = ? WHERE id = ?");
  const revokeDevice = db.prepare("UPDATE account_devices SET revoked_at = ? WHERE account_id = ? AND id = ? AND revoked_at IS NULL");
  const rotateDevice = db.prepare("UPDATE account_devices SET token_hash = ? WHERE account_id = ? AND id = ? AND revoked_at IS NULL");
  const revokeCodes = db.prepare(`UPDATE account_enrolments SET revoked_at = ?
    WHERE account_id = ? AND used_at IS NULL AND revoked_at IS NULL`);
  const revokeDeviceCodes = db.prepare(`UPDATE account_enrolments SET revoked_at = ?
    WHERE account_id = ? AND created_by_device_id = ? AND used_at IS NULL AND revoked_at IS NULL`);
  const revokeAccountScripts = db.prepare("UPDATE invitations SET revoked = 1, revocation_reason = 'access-removed' WHERE account_id = ? AND revoked = 0");
  const revokeDeviceScripts = db.prepare(`UPDATE invitations SET revoked = 1, revocation_reason = 'access-removed'
    WHERE account_id = ? AND account_device_id = ? AND revoked = 0`);

  function authenticate(token: string) {
    const row = findDevice.get(tokenHash(token));
    if (!row) return;
    const deviceId = String(row.deviceId);
    seen.run(Date.now(), deviceId);
    return { deviceId, accountId: String(row.accountId), displayName: String(row.displayName) };
  }

  function invalidateDevice(accountId: string, deviceId: string) {
    revokeDeviceCodes.run(Date.now(), accountId, deviceId);
    revokeDeviceScripts.run(accountId, deviceId);
  }

  function hostingDevice(token: string) {
    const row = findDevice.get(tokenHash(token));
    if (!row) return;
    return {
      accountId: String(row.accountId), deviceId: String(row.deviceId), displayName: String(row.displayName),
      canHost: row.canHost === 1, maxScripts: typeof row.maxScripts === "number" ? row.maxScripts : null
    };
  }

  return {
    authenticate,
    hostingDevice,
    claim(token: string, script: string, proof: string) {
      return transaction(db, () => {
        const device = hostingDevice(token);
        if (!device) return;
        const claimed = access.claimLegacy(script, proof, token, device);
        if (typeof claimed === "object") seen.run(Date.now(), device.deviceId);
        return claimed;
      });
    },
    scripts(token: string, accountId: string) {
      return authenticate(token)?.accountId === accountId ? scriptsOf(accountId) : undefined;
    },
    leaveScript(token: string, accountId: string, script: string) {
      return transaction(db, () =>
        authenticate(token)?.accountId === accountId ? access.leave(script, accountId) : undefined);
    },
    transferOffers(token: string, accountId: string) {
      const device = authenticate(token);
      return device?.accountId === accountId ? transfers.received(accountId) : undefined;
    },
    acceptTransfer(token: string, accountId: string, offerId: string) {
      return transaction(db, () => {
        const device = hostingDevice(token);
        if (device?.accountId !== accountId) return;
        const accepted = transfers.accept(offerId, token, device);
        if (typeof accepted === "object") seen.run(Date.now(), device.deviceId);
        return accepted;
      });
    },
    declineTransfer(token: string, accountId: string, offerId: string) {
      return transaction(db, () => {
        const device = authenticate(token);
        return device?.accountId === accountId ? transfers.decline(offerId, accountId) : undefined;
      });
    },
    membership(token: string, script: string) {
      const account = findDevice.get(tokenHash(token));
      if (typeof account?.accountId !== "string") return;
      return access.membershipLevel(script, account.accountId) ?? "not-member";
    },
    create(displayName: string) {
      const accountId = randomUUID();
      insertAccount.run(accountId, displayName, Date.now());
      return { accountId, displayName };
    },
    list: () => listAccounts.all().map(row => ({ ...row, canHost: row.canHost === 1 })),
    setHosting(accountId: string, canHost: boolean, maxScripts: number | null) {
      if (maxScripts === null ? canHost : !Number.isSafeInteger(maxScripts) || maxScripts < 0) return "invalid";
      return updateHosting.run(canHost ? 1 : 0, maxScripts, accountId).changes ? "updated" : "not-found";
    },
    setEnabled(accountId: string, enabled: boolean) {
      return transaction(db, () => {
        const now = Date.now();
        if (!updateStatus.run(enabled ? "active" : "disabled", enabled ? null : now, accountId).changes) return false;
        if (!enabled) {
          revokeCodes.run(now, accountId);
          revokeAccountScripts.run(accountId);
        }
        return true;
      });
    },
    mintEnrolment(accountId: string, deviceId: string | null) {
      return transaction(db, () => {
        if (accountStatus.get(accountId)?.status !== "active") return;
        const now = Date.now();
        pruneCodes.run(accountId, now);
        if (Number(activeCodes.get(accountId)?.total) >= MAX_ACTIVE_ENROLMENTS) return "limit" as const;
        const code = "ae_" + randomBytes(32).toString("base64url");
        const expiresAt = now + ENROLMENT_MS;
        insertCode.run(randomUUID(), accountId, tokenHash(code), deviceId, expiresAt);
        return { code, expiresAt };
      });
    },
    enrol(code: string, label: string) {
      return transaction(db, () => {
        const now = Date.now();
        const enrolment = findEnrolment.get(tokenHash(code), now);
        if (!enrolment) return;
        const { accountId, displayName, id } = enrolment as Record<"accountId" | "displayName" | "id", string>;
        const deviceId = randomUUID();
        const token = "ad_" + randomBytes(32).toString("base64url");
        insertDevice.run(deviceId, accountId, tokenHash(token), label, now, now);
        useEnrolment.run(now, id);
        return { accountId, displayName, deviceId, token };
      });
    },
    devices(accountId: string) {
      return accountStatus.get(accountId) && listDevices.all(accountId);
    },
    revoke(accountId: string, deviceId: string) {
      return transaction(db, () => {
        if (!revokeDevice.run(Date.now(), accountId, deviceId).changes) return false;
        invalidateDevice(accountId, deviceId);
        return true;
      });
    },
    rotate(accountId: string, deviceId: string) {
      return transaction(db, () => {
        const token = "ad_" + randomBytes(32).toString("base64url");
        if (!rotateDevice.run(tokenHash(token), accountId, deviceId).changes) return;
        invalidateDevice(accountId, deviceId);
        return { deviceId, token };
      });
    },
    exchange(token: string, script: string, proof?: string) {
      return transaction(db, () => {
        const account = authenticate(token);
        if (!account) return;
        return access.issueForAccount(script, proof, token, account) ?? (proof === undefined ? "not-member" as const : undefined);
      });
    }
  };
}
