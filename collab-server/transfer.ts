import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import type { TransferOffer, TransferOfferStatus, TransferRefusal } from "../shared/collaboration-ownership.ts";
import { hostingCreator } from "./access.ts";
import type { scriptAccess } from "./access.ts";

export const TRANSFER_OFFER_MS = 7 * 86_400_000;
const RESOLVED_OFFER_MS = 30 * 86_400_000;

type Access = Pick<ReturnType<typeof scriptAccess>, "manages" | "hasHostingSlot" | "issueForAccount">;
type HostingDevice = Parameters<typeof hostingCreator>[0];
type OfferChange = "forbidden" | "inactive" | TransferRefusal;

export function ownershipTransfers(db: DatabaseSync, access: Access) {
  const fields = `o.id, o.script_id, o.from_account_id, f.display_name AS from_name, o.to_account_id,
    t.display_name AS to_name, o.created_at, o.expires_at, o.status`;
  const joined = `transfer_offers o JOIN accounts f ON f.id = o.from_account_id JOIN accounts t ON t.id = o.to_account_id
    JOIN scripts s ON s.name = o.script_id`;
  const latest = db.prepare(`SELECT ${fields} FROM ${joined}
    WHERE o.script_id = ? AND o.from_account_id = s.owner_account_id ORDER BY o.created_at DESC, o.rowid DESC LIMIT 1`);
  const received = db.prepare(`SELECT ${fields} FROM ${joined} WHERE o.to_account_id = ? ORDER BY o.created_at DESC, o.id`);
  const byId = db.prepare(`SELECT ${fields}, s.status AS script_status, s.owner_account_id FROM ${joined} WHERE o.id = ?`);
  const script = db.prepare("SELECT status, owner_account_id FROM scripts WHERE name = ?");
  const activeAccount = db.prepare("SELECT 1 FROM accounts WHERE id = ? AND status = 'active'");
  const livePending = db.prepare("SELECT 1 FROM transfer_offers WHERE script_id = ? AND status = 'pending' AND expires_at > ?");
  const closePending = db.prepare(`UPDATE transfer_offers SET status = CASE WHEN expires_at <= ?1 THEN 'expired' ELSE ?2 END,
    resolved_at = ?1 WHERE script_id = ?3 AND status = 'pending'`);
  const prune = db.prepare("DELETE FROM transfer_offers WHERE script_id = ? AND status <> 'pending' AND resolved_at <= ?");
  const insert = db.prepare(`INSERT INTO transfer_offers (id, script_id, from_account_id, to_account_id, created_at, expires_at, status)
    VALUES (?, ?, ?, ?, ?, ?, 'pending')`);
  const resolve = db.prepare("UPDATE transfer_offers SET status = ?, resolved_at = ? WHERE id = ? AND status = 'pending'");
  const touch = db.prepare("UPDATE scripts SET untouched = 0 WHERE name = ? AND untouched = 1");
  const handOff = db.prepare(`UPDATE scripts SET owner_account_id = ?, untouched = 0
    WHERE name = ? AND status = 'active' AND owner_account_id = ?`);
  const keepFormerOwner = db.prepare(`INSERT INTO script_members (script_id, account_id, access_level, added_at, updated_at)
    VALUES (?1, ?2, 'editor', ?3, ?3)
    ON CONFLICT(script_id, account_id) DO UPDATE SET access_level = 'editor', updated_at = excluded.updated_at`);
  const dropMember = db.prepare("DELETE FROM script_members WHERE script_id = ? AND account_id = ?");
  const owners = "SELECT id FROM invitations WHERE script = ?1 AND access_level = 'owner'";
  const revokeSuperseded = db.prepare(`UPDATE invitations SET revoked = 1, revocation_reason = 'access-removed'
    WHERE script = ?1 AND revoked = 0 AND (access_level = 'owner' OR account_id IN (?2, ?3)
      OR parent_link IN (${owners}) OR account_grant IN (${owners}))`);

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

  function offer(row: Record<string, unknown>, now = Date.now()): TransferOffer {
    const stored = row.status as TransferOfferStatus;
    return {
      id: String(row.id), scriptId: String(row.script_id),
      from: { accountId: String(row.from_account_id), displayName: String(row.from_name) },
      to: { accountId: String(row.to_account_id), displayName: String(row.to_name) },
      createdAt: Number(row.created_at), expiresAt: Number(row.expires_at),
      status: stored === "pending" && Number(row.expires_at) <= now ? "expired" : stored
    };
  }

  function unusable(row: Record<string, unknown>, now: number): Exclude<TransferOfferStatus, "pending"> | null {
    if (row.status !== "pending") return row.status as Exclude<TransferOfferStatus, "pending">;
    const ended = Number(row.expires_at) <= now ? "expired"
      : row.script_status !== "active" || row.owner_account_id !== row.from_account_id ? "revoked" : null;
    if (ended) resolve.run(ended, now, String(row.id));
    return ended;
  }

  function addressed(offerId: string, accountId: string) {
    const row = byId.get(offerId);
    return row?.to_account_id === accountId ? row : undefined;
  }

  return {
    outgoing(name: string): TransferOffer | null {
      const row = latest.get(name);
      return row ? offer(row) : null;
    },
    received(accountId: string): TransferOffer[] {
      const now = Date.now();
      return received.all(accountId).map(row => offer(row, now));
    },
    create(name: string, token: string | null, recipient: string): TransferOffer | OfferChange {
      return transaction(() => {
        if (!access.manages(name, token)) return "forbidden";
        const current = script.get(name);
        if (current?.status !== "active") return "inactive";
        const owner = current.owner_account_id;
        if (typeof owner !== "string") return "not-claimed";
        if (recipient === owner) return "self-transfer";
        if (!activeAccount.get(recipient)) return "unknown-account";
        const now = Date.now();
        const id = randomUUID();
        closePending.run(now, "replaced", name);
        prune.run(name, now - RESOLVED_OFFER_MS);
        insert.run(id, name, owner, recipient, now, now + TRANSFER_OFFER_MS);
        touch.run(name);
        const row = byId.get(id);
        if (!row) throw new Error("Transfer offer was not stored.");
        return offer(row, now);
      });
    },
    cancel(name: string, token: string | null): "cancelled" | "none" | "forbidden" | "inactive" {
      return transaction(() => {
        if (!access.manages(name, token)) return "forbidden";
        if (script.get(name)?.status !== "active") return "inactive";
        const now = Date.now();
        const live = !!livePending.get(name, now);
        closePending.run(now, "cancelled", name);
        return live ? "cancelled" : "none";
      });
    },
    accept(offerId: string, deviceToken: string, device: HostingDevice) {
      const row = addressed(offerId, device.accountId);
      if (!row) return;
      const now = Date.now();
      const refusal: TransferRefusal | null = unusable(row, now);
      if (refusal) return refusal;
      const creator = hostingCreator(device, deviceToken, "script:accept-transfer");
      if (!creator) return "not-hosting";
      if (!access.hasHostingSlot(creator)) return "hosting-limit";
      const name = String(row.script_id);
      const former = String(row.from_account_id);
      if (handOff.run(device.accountId, name, former).changes !== 1) throw new Error("Ownership changed during the handoff.");
      keepFormerOwner.run(name, former, now);
      dropMember.run(name, device.accountId);
      revokeSuperseded.run(name, former, device.accountId);
      resolve.run("accepted", now, offerId);
      const issued = access.issueForAccount(name, undefined, deviceToken, device);
      if (!issued) throw new Error("The new owner could not receive a credential.");
      return { scriptId: name, ...issued };
    },
    decline(offerId: string, accountId: string): "declined" | Exclude<TransferOfferStatus, "pending"> | undefined {
      const row = addressed(offerId, accountId);
      if (!row) return;
      const refusal = unusable(row, Date.now());
      if (refusal) return refusal;
      resolve.run("declined", Date.now(), offerId);
      return "declined";
    }
  };
}
