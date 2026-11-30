import { lstatSync, readdirSync } from "node:fs";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { isSha256Hex } from "../shared/blob-policy.ts";
import { accountUsageKey, scriptUsageKey } from "./diagnostics.ts";

interface ScriptStorageInventory {
  readonly key: string;
  readonly status: "active" | "pending" | "deleted";
  readonly headBytes: number;
  readonly historyBytes: number;
  readonly journalBytes: number;
  readonly quarantineBytes: number;
  readonly pictureBytes: number;
  readonly sharedPictureBytes: number;
  readonly invitationCount: number;
  readonly credentialCount: number;
  readonly reclaimableBytes: number;
  readonly pinnedBytes: number;
}

function emptyUsage() {
  return { scriptCount: 0, headBytes: 0, historyBytes: 0, legacyBytes: 0, journalBytes: 0, quarantineBytes: 0, pictureBytes: 0 };
}

function emptyOwnerUsage() {
  return { live: emptyUsage(), deleted: emptyUsage() };
}

type StorageOwnerUsage = ReturnType<typeof emptyOwnerUsage>;

export interface RelayStorageInventory {
  readonly scripts: readonly ScriptStorageInventory[];
  readonly ownerUsage: {
    readonly accounts: readonly (StorageOwnerUsage & { readonly key: string })[];
    readonly unclaimed: StorageOwnerUsage;
  };
  readonly headBytes: number;
  readonly pictureBytes: number;
  readonly orphanPictureBytes: number;
  readonly jointlyReclaimablePictureBytes: number;
  readonly unattributedHeadBytes: number;
  readonly reclaimableBytes: number;
  readonly pinnedBytes: number;
}

export function storedPictureSizes(directory: string): Map<string, number> {
  const path = join(directory, "pictures");
  let entries;
  try {
    entries = readdirSync(path, { withFileTypes: true });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return new Map();
    throw error;
  }
  const sizes = new Map<string, number>();
  for (const entry of entries) {
    if (!entry.isFile() || !isSha256Hex(entry.name)) continue;
    const file = lstatSync(join(path, entry.name), { throwIfNoEntry: false });
    if (file?.isFile()) sizes.set(entry.name, file.size);
  }
  return sizes;
}

export function storageInventory(db: DatabaseSync, directory: string) {
  const storedHead = db.prepare("SELECT coalesce(sum(length(state)), 0) AS bytes FROM documents");
  const scriptData = db.prepare(`WITH markers AS (
      SELECT script, sum(octet_length(name)) AS bytes FROM history_markers GROUP BY script
    ), legacy AS (
      SELECT versions.script, sum(length(chunk.payload)) AS bytes FROM versions
      JOIN version_chunks AS chunk ON chunk.version_id = versions.id GROUP BY versions.script
    ), credentials AS (
      SELECT script, count(*) AS total, count(*) FILTER (WHERE kind <> 'device') AS invitations
      FROM invitations GROUP BY script
    )
    SELECT s.name, s.status, s.owner_account_id, coalesce(length(d.state), 0) AS head,
      (SELECT coalesce(sum(length(encoded_snapshot)), 0) FROM history_snapshots WHERE script = s.name)
        + coalesce(markers.bytes, 0) AS history,
      coalesce(legacy.bytes, 0) AS legacy,
      (SELECT coalesce(sum(length(payload)), 0) FROM update_journal WHERE script = s.name) AS journal,
      (SELECT coalesce(sum(length(payload)), 0) FROM update_quarantine WHERE script = s.name) AS quarantine,
      coalesce(credentials.invitations, 0) AS invitations,
      coalesce(credentials.total, 0) + (password.script IS NOT NULL) +
        (SELECT count(*) FROM join_requests WHERE script_id = s.name AND status = 'pending' AND expires_at > unixepoch() * 1000) AS credentials
    FROM scripts AS s
    LEFT JOIN documents AS d ON d.name = s.name
    LEFT JOIN markers ON markers.script = s.name
    LEFT JOIN legacy ON legacy.script = s.name
    LEFT JOIN credentials ON credentials.script = s.name
    LEFT JOIN link_passwords AS password ON password.script = s.name
    ORDER BY s.name`);
  const pictureReferences = db.prepare(`SELECT picture.sha, picture.script, script.status FROM script_pictures AS picture
    JOIN scripts AS script ON script.name = picture.script ORDER BY picture.sha`);

  return (): RelayStorageInventory => {
    const sizes = storedPictureSizes(directory);
    const references = new Map<string, { scripts: string[]; hasRetainedScript: boolean }>();
    for (const row of pictureReferences.iterate()) {
      const sha = String(row.sha);
      const reference = references.get(sha) ?? { scripts: [], hasRetainedScript: false };
      reference.scripts.push(String(row.script));
      reference.hasRetainedScript ||= row.status !== "deleted";
      references.set(sha, reference);
    }

    const pictureUsage = new Map<string, { bytes: number; sharedBytes: number }>();
    let pictureBytes = 0;
    let reclaimablePictureBytes = 0;
    let orphanPictureBytes = 0;
    let jointlyReclaimablePictureBytes = 0;
    for (const [sha, bytes] of sizes) {
      pictureBytes += bytes;
      const reference = references.get(sha);
      if (!reference) {
        orphanPictureBytes += bytes;
        continue;
      }
      const shared = reference.scripts.length > 1;
      if (!reference.hasRetainedScript) {
        reclaimablePictureBytes += bytes;
        if (shared) jointlyReclaimablePictureBytes += bytes;
      }
      for (const script of reference.scripts) {
        const usage = pictureUsage.get(script) ?? { bytes: 0, sharedBytes: 0 };
        usage.bytes += bytes;
        if (shared) usage.sharedBytes += bytes;
        pictureUsage.set(script, usage);
      }
    }

    const headBytes = Number(storedHead.get()?.bytes ?? 0);
    let unattributedHeadBytes = headBytes;
    let reclaimableDataBytes = 0;
    let pinnedDataBytes = 0;
    const byOwner = new Map<string, StorageOwnerUsage>();
    const unclaimed = emptyOwnerUsage();
    const scripts = scriptData.all().map((row): ScriptStorageInventory => {
      const status = row.status as ScriptStorageInventory["status"];
      const headBytes = Number(row.head);
      const historyBytes = Number(row.history);
      const legacyBytes = Number(row.legacy);
      const journalBytes = Number(row.journal);
      const quarantineBytes = Number(row.quarantine);
      const { bytes = 0, sharedBytes = 0 } = pictureUsage.get(String(row.name)) ?? {};
      const dataBytes = headBytes + historyBytes + legacyBytes + journalBytes + quarantineBytes;
      const reclaimableBytes = status === "deleted" ? dataBytes + bytes - sharedBytes : 0;
      const credentialCount = Number(row.credentials);
      if (status !== "deleted" || dataBytes + bytes + credentialCount > 0) {
        const ownerId = typeof row.owner_account_id === "string" ? row.owner_account_id : null;
        const owner = ownerId === null ? unclaimed : byOwner.get(ownerId) ?? emptyOwnerUsage();
        if (ownerId !== null) byOwner.set(ownerId, owner);
        const usage = status === "deleted" ? owner.deleted : owner.live;
        usage.scriptCount++;
        usage.headBytes += headBytes;
        usage.historyBytes += historyBytes;
        usage.legacyBytes += legacyBytes;
        usage.journalBytes += journalBytes;
        usage.quarantineBytes += quarantineBytes;
        usage.pictureBytes += bytes;
      }
      unattributedHeadBytes -= headBytes;
      if (status === "deleted") reclaimableDataBytes += dataBytes;
      else pinnedDataBytes += dataBytes;
      return {
        key: scriptUsageKey(String(row.name)), status, headBytes, historyBytes: historyBytes + legacyBytes, journalBytes, quarantineBytes,
        pictureBytes: bytes, sharedPictureBytes: sharedBytes,
        invitationCount: Number(row.invitations), credentialCount,
        reclaimableBytes, pinnedBytes: dataBytes + bytes - reclaimableBytes
      };
    });

    const reclaimablePictures = reclaimablePictureBytes + orphanPictureBytes;
    const accounts = Array.from(byOwner, ([id, usage]) => ({ key: accountUsageKey(id), ...usage }))
      .sort((a, b) => a.key.localeCompare(b.key));
    return {
      scripts, ownerUsage: { accounts, unclaimed }, headBytes, pictureBytes, orphanPictureBytes, jointlyReclaimablePictureBytes, unattributedHeadBytes,
      reclaimableBytes: reclaimableDataBytes + reclaimablePictures,
      pinnedBytes: pinnedDataBytes + unattributedHeadBytes + pictureBytes - reclaimablePictures
    };
  };
}
