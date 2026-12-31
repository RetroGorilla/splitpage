import { createHash } from "node:crypto";
import { closeSync, mkdirSync, openSync, statSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { RelayError } from "./config.ts";

export const DB_NAME = "relay.sqlite";
export const BACKUP_LOCK_NAME = "relay-backup-lock.sqlite";
const APPLICATION_ID = 0x53504c54;
export const STORAGE_VERSION = 19;
export const MAX_DEVICE_CREDENTIALS_PER_SCRIPT = 96;
const DOCUMENTS_SCHEMA = "CREATE TABLE documents (name TEXT PRIMARY KEY NOT NULL, state BLOB NOT NULL) STRICT";
const VERSION_GENERATION = "version_generation INTEGER NOT NULL DEFAULT 0 CHECK (version_generation >= 0)";
const V5_DOCUMENTS_SCHEMA = `CREATE TABLE documents (name TEXT PRIMARY KEY NOT NULL, state BLOB NOT NULL, ${VERSION_GENERATION}) STRICT`;
const V1_SCRIPTS_SCHEMA = "CREATE TABLE scripts (name TEXT PRIMARY KEY NOT NULL, status TEXT NOT NULL CHECK (status IN ('pending', 'active', 'deleted'))) STRICT";
const V4_SCRIPTS_SCHEMA = "CREATE TABLE scripts (name TEXT PRIMARY KEY NOT NULL, status TEXT NOT NULL CHECK (status IN ('pending', 'active', 'deleted')), untouched INTEGER NOT NULL DEFAULT 0 CHECK (untouched IN (0, 1))) STRICT";
const V1_INVITATIONS_SCHEMA = "CREATE TABLE invitations (id TEXT PRIMARY KEY NOT NULL, script TEXT NOT NULL REFERENCES scripts(name), label TEXT NOT NULL, token_hash BLOB NOT NULL UNIQUE CHECK (length(token_hash) = 32), revoked INTEGER NOT NULL DEFAULT 0 CHECK (revoked IN (0, 1))) STRICT";
const V4_INVITATIONS_SCHEMA = "CREATE TABLE invitations (id TEXT PRIMARY KEY NOT NULL, script TEXT NOT NULL REFERENCES scripts(name), label TEXT NOT NULL, token_hash BLOB NOT NULL UNIQUE CHECK (length(token_hash) = 32), revoked INTEGER NOT NULL DEFAULT 0 CHECK (revoked IN (0, 1)), role TEXT NOT NULL DEFAULT 'guest' CHECK (role IN ('owner', 'guest')), creation_id TEXT REFERENCES creations(id)) STRICT";
const V2_CREATIONS_SCHEMA = "CREATE TABLE creations (id TEXT PRIMARY KEY NOT NULL, script TEXT NOT NULL UNIQUE REFERENCES scripts(name)) STRICT";
const V4_CREATIONS_SCHEMA = "CREATE TABLE creations (id TEXT PRIMARY KEY NOT NULL, script TEXT NOT NULL UNIQUE REFERENCES scripts(name), content_hash BLOB CHECK (content_hash IS NULL OR length(content_hash) = 32)) STRICT";
const PICTURE_SCHEMA = "CREATE TABLE script_pictures (script TEXT NOT NULL REFERENCES scripts(name), sha TEXT NOT NULL, bytes INTEGER NOT NULL, mime TEXT NOT NULL, PRIMARY KEY (script, sha)) STRICT";
const CREATE_PICTURES = PICTURE_SCHEMA + "; CREATE INDEX script_pictures_sha ON script_pictures(sha)";
const V1_SCHEMAS = { documents: DOCUMENTS_SCHEMA, scripts: V1_SCRIPTS_SCHEMA, invitations: V1_INVITATIONS_SCHEMA };
const V2_SCHEMAS = { ...V1_SCHEMAS, creations: V2_CREATIONS_SCHEMA };
const V3_SCHEMAS = { ...V2_SCHEMAS, script_pictures: PICTURE_SCHEMA };
const V4_SCHEMAS = {
  documents: DOCUMENTS_SCHEMA,
  scripts: V4_SCRIPTS_SCHEMA,
  invitations: V4_INVITATIONS_SCHEMA,
  creations: V4_CREATIONS_SCHEMA,
  script_pictures: PICTURE_SCHEMA
};
export const VERSION_CHUNK_BYTES = 512 * 1024;
const VERSIONS_SCHEMA = "CREATE TABLE versions (id TEXT PRIMARY KEY NOT NULL, script TEXT NOT NULL REFERENCES scripts(name), generation INTEGER NOT NULL CHECK (generation > 0), created_at INTEGER NOT NULL, bytes INTEGER NOT NULL CHECK (bytes > 0), content_hash BLOB NOT NULL CHECK (length(content_hash) = 32), names TEXT NOT NULL DEFAULT '[]' CHECK (json_type(names) = 'array'), status TEXT NOT NULL CHECK (status IN ('staged', 'published', 'retired'))) STRICT";
const VERSION_CHUNKS_SCHEMA = `CREATE TABLE version_chunks (version_id TEXT NOT NULL REFERENCES versions(id), part INTEGER NOT NULL CHECK (part >= 0), payload BLOB NOT NULL CHECK (length(payload) BETWEEN 1 AND ${VERSION_CHUNK_BYTES}), PRIMARY KEY (version_id, part)) STRICT`;
const CREATE_VERSIONS = VERSIONS_SCHEMA + "; " + VERSION_CHUNKS_SCHEMA +
  "; CREATE INDEX published_versions ON versions(script, created_at DESC, id DESC) WHERE status = 'published'" +
  "; CREATE INDEX unpublished_versions ON versions(id) WHERE status <> 'published'";
const V5_SCHEMAS = { ...V4_SCHEMAS, documents: V5_DOCUMENTS_SCHEMA, versions: VERSIONS_SCHEMA, version_chunks: VERSION_CHUNKS_SCHEMA };
const PASSWORD_SCHEMA = "CREATE TABLE link_passwords (script TEXT PRIMARY KEY NOT NULL REFERENCES scripts(name), salt BLOB NOT NULL CHECK (length(salt) = 32), key BLOB NOT NULL CHECK (length(key) = 32)) STRICT";
const INVITATION_KIND = "kind TEXT NOT NULL DEFAULT 'invitation' CHECK (kind IN ('invitation', 'link', 'device'))";
const REVOCATION_REASON = "revocation_reason TEXT CHECK (revocation_reason IN ('password-changed', 'access-removed'))";
const V6_INVITATIONS_SCHEMA = V4_INVITATIONS_SCHEMA.replace(") STRICT", `, ${INVITATION_KIND}, ${REVOCATION_REASON}) STRICT`);
const V6_SCHEMAS = { ...V5_SCHEMAS, invitations: V6_INVITATIONS_SCHEMA, link_passwords: PASSWORD_SCHEMA };
const PARENT_LINK = "parent_link TEXT REFERENCES invitations(id)";
const V7_INVITATIONS_SCHEMA = V6_INVITATIONS_SCHEMA.replace(") STRICT", `, ${PARENT_LINK}) STRICT`);
const DEVICE_INDEX = "CREATE INDEX script_device_credentials ON invitations(script) WHERE kind = 'device'";
const V7_SCHEMAS = { ...V6_SCHEMAS, invitations: V7_INVITATIONS_SCHEMA };
const VERSION_EDITORS_SCHEMA = "CREATE TABLE version_editors (script TEXT NOT NULL REFERENCES documents(name) ON DELETE CASCADE, name TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 80), generation INTEGER NOT NULL CHECK (generation > 0), PRIMARY KEY (script, name)) STRICT";
const V8_SCHEMAS = { ...V7_SCHEMAS, version_editors: VERSION_EDITORS_SCHEMA };
const HISTORY_SNAPSHOTS_SCHEMA = `CREATE TABLE history_snapshots (
  script TEXT NOT NULL REFERENCES scripts(name),
  sequence INTEGER NOT NULL CHECK (sequence > 0),
  created_at INTEGER NOT NULL,
  format TEXT NOT NULL,
  encoded_snapshot BLOB NOT NULL CHECK (length(encoded_snapshot) > 0),
  editors TEXT NOT NULL CHECK (json_type(editors) = 'array'),
  kind TEXT NOT NULL CHECK (kind IN ('store', 'reconnect')),
  PRIMARY KEY (script, sequence)
) STRICT`;
const HISTORY_MARKERS_SCHEMA = `CREATE TABLE history_markers (
  id INTEGER PRIMARY KEY,
  script TEXT NOT NULL,
  sequence INTEGER NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('named', 'before-restore')),
  name TEXT NOT NULL CHECK (length(name) > 0),
  protected_until INTEGER,
  CHECK ((kind = 'before-restore') = (protected_until IS NOT NULL)),
  FOREIGN KEY (script, sequence) REFERENCES history_snapshots(script, sequence)
) STRICT`;
const CREATE_HISTORY = HISTORY_SNAPSHOTS_SCHEMA + "; " + HISTORY_MARKERS_SCHEMA;
const V9_SCHEMAS = { ...V8_SCHEMAS, history_snapshots: HISTORY_SNAPSHOTS_SCHEMA, history_markers: HISTORY_MARKERS_SCHEMA };
const EDITORS_CAN_NAME = "editors_can_name INTEGER NOT NULL DEFAULT 0 CHECK (editors_can_name IN (0, 1))";
const V10_SCRIPTS_SCHEMA = V4_SCRIPTS_SCHEMA.replace(") STRICT", `, ${EDITORS_CAN_NAME}) STRICT`);
const V10_SCHEMAS = { ...V9_SCHEMAS, scripts: V10_SCRIPTS_SCHEMA };
const ACCESS_LEVEL = "access_level TEXT NOT NULL DEFAULT 'editor' CHECK (access_level IN ('owner', 'editor', 'viewer'))";
const V11_INVITATIONS_SCHEMA = V7_INVITATIONS_SCHEMA.replace(") STRICT", `, ${ACCESS_LEVEL}) STRICT`);
const V11_SCHEMAS = { ...V10_SCHEMAS, invitations: V11_INVITATIONS_SCHEMA };
const UPDATE_COLUMNS = `
  script TEXT NOT NULL REFERENCES scripts(name),
  seq INTEGER NOT NULL CHECK (seq > 0),
  payload BLOB NOT NULL CHECK (length(payload) > 0),
  received_at INTEGER NOT NULL,
  editor TEXT,
  returning_sync INTEGER NOT NULL CHECK (returning_sync IN (0, 1)),`;
const UPDATE_JOURNAL_SCHEMA = `CREATE TABLE update_journal (${UPDATE_COLUMNS}
  PRIMARY KEY (script, seq)
) STRICT`;
const UPDATE_QUARANTINE_SCHEMA = `CREATE TABLE update_quarantine (${UPDATE_COLUMNS}
  reason TEXT NOT NULL CHECK (reason IN ('apply-failed', 'uncovered', 'uncovered-suffix')),
  quarantined_at INTEGER NOT NULL,
  verified_at INTEGER,
  PRIMARY KEY (script, seq)
) STRICT`;
const CREATE_UPDATE_JOURNAL = UPDATE_JOURNAL_SCHEMA + "; " + UPDATE_QUARANTINE_SCHEMA;
const V12_SCHEMAS = { ...V11_SCHEMAS, update_journal: UPDATE_JOURNAL_SCHEMA, update_quarantine: UPDATE_QUARANTINE_SCHEMA };
const DELETED_AT = "deleted_at INTEGER";
const V13_SCRIPTS_SCHEMA = V10_SCRIPTS_SCHEMA.replace(") STRICT", `, ${DELETED_AT}) STRICT`);
const V13_SCHEMAS = { ...V12_SCHEMAS, scripts: V13_SCRIPTS_SCHEMA };
const ACCOUNTS_SCHEMA = `CREATE TABLE accounts (
  id TEXT PRIMARY KEY NOT NULL,
  display_name TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'disabled')),
  can_host INTEGER NOT NULL DEFAULT 0 CHECK (can_host IN (0, 1)),
  max_scripts INTEGER CHECK (max_scripts >= 0),
  created_at INTEGER NOT NULL,
  disabled_at INTEGER
) STRICT`;
const ACCOUNT_DEVICES_SCHEMA = `CREATE TABLE account_devices (
  id TEXT PRIMARY KEY NOT NULL,
  account_id TEXT NOT NULL REFERENCES accounts(id),
  token_hash BLOB NOT NULL UNIQUE CHECK (length(token_hash) = 32),
  label TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  revoked_at INTEGER,
  last_seen_at INTEGER,
  UNIQUE (account_id, id)
) STRICT`;
const ACCOUNT_ENROLMENTS_SCHEMA = `CREATE TABLE account_enrolments (
  id TEXT PRIMARY KEY NOT NULL,
  account_id TEXT NOT NULL REFERENCES accounts(id),
  code_hash BLOB NOT NULL UNIQUE CHECK (length(code_hash) = 32),
  created_by_device_id TEXT,
  expires_at INTEGER NOT NULL,
  used_at INTEGER,
  revoked_at INTEGER,
  FOREIGN KEY (account_id, created_by_device_id) REFERENCES account_devices(account_id, id)
) STRICT`;
const ACCOUNT_ID = "account_id TEXT REFERENCES accounts(id)";
const ACCOUNT_DEVICE_ID = "account_device_id TEXT REFERENCES account_devices(id)";
const ACCOUNT_GRANT = `account_grant TEXT CHECK (
  (account_id IS NULL AND account_device_id IS NULL AND account_grant IS NULL) OR
  (account_id IS NOT NULL AND account_device_id IS NOT NULL AND account_grant IS NOT NULL)
)`;
const V14_INVITATIONS_SCHEMA = V11_INVITATIONS_SCHEMA.replace(") STRICT", `, ${ACCOUNT_ID}, ${ACCOUNT_DEVICE_ID}, ${ACCOUNT_GRANT}) STRICT`);
const CREATE_ACCOUNTS = `${ACCOUNTS_SCHEMA}; ${ACCOUNT_DEVICES_SCHEMA}; ${ACCOUNT_ENROLMENTS_SCHEMA};
  CREATE INDEX account_enrolments_by_account ON account_enrolments(account_id);
  CREATE INDEX account_invitations ON invitations(account_id, account_device_id, script) WHERE account_id IS NOT NULL;
  CREATE INDEX account_grants ON invitations(account_grant) WHERE account_grant IS NOT NULL`;
const V14_SCHEMAS = {
  ...V13_SCHEMAS, invitations: V14_INVITATIONS_SCHEMA,
  accounts: ACCOUNTS_SCHEMA, account_devices: ACCOUNT_DEVICES_SCHEMA, account_enrolments: ACCOUNT_ENROLMENTS_SCHEMA
};

const JOIN_POLICY = "join_policy TEXT NOT NULL DEFAULT 'link' CHECK (join_policy IN ('link', 'approval', 'members'))";
const APPROVED_JOIN = "approved_join INTEGER NOT NULL DEFAULT 0 CHECK (approved_join IN (0, 1))";
const NAMED_BY = "named_by TEXT";
const V15_SCRIPTS_SCHEMA = V13_SCRIPTS_SCHEMA.replace(") STRICT", `, ${JOIN_POLICY}) STRICT`);
const V15_INVITATIONS_SCHEMA = V14_INVITATIONS_SCHEMA.replace(") STRICT", `, ${APPROVED_JOIN}) STRICT`);
const V15_MARKERS_SCHEMA = HISTORY_MARKERS_SCHEMA.replace("protected_until INTEGER,", `protected_until INTEGER, ${NAMED_BY},`);
const MEMBERS_SCHEMA = `CREATE TABLE script_members (
  script_id TEXT NOT NULL REFERENCES scripts(name),
  account_id TEXT NOT NULL REFERENCES accounts(id),
  ${ACCESS_LEVEL},
  added_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (script_id, account_id)
) STRICT`;
const JOIN_REQUESTS_SCHEMA = `CREATE TABLE join_requests (
  id TEXT PRIMARY KEY NOT NULL,
  script_id TEXT NOT NULL REFERENCES scripts(name),
  link_invitation_id TEXT REFERENCES invitations(id),
  account_id TEXT REFERENCES accounts(id),
  token_hash BLOB NOT NULL UNIQUE CHECK (length(token_hash) = 32),
  display_name TEXT NOT NULL,
  requested_access_level TEXT NOT NULL CHECK (requested_access_level IN ('editor', 'viewer')),
  status TEXT NOT NULL CHECK (status IN ('pending', 'approved', 'declined', 'expired')),
  created_at INTEGER NOT NULL,
  resolved_at INTEGER,
  expires_at INTEGER NOT NULL,
  approved_invitation_id TEXT REFERENCES invitations(id) ON DELETE SET NULL,
  approved_access_level TEXT CHECK (approved_access_level IN ('editor', 'viewer')),
  CHECK ((status = 'approved') = (approved_access_level IS NOT NULL))
) STRICT`;
const CREATE_MEMBERSHIP = `${MEMBERS_SCHEMA}; ${JOIN_REQUESTS_SCHEMA};
  CREATE INDEX join_requests_by_script ON join_requests(script_id, expires_at)`;
const V15_SCHEMAS = {
  ...V14_SCHEMAS, scripts: V15_SCRIPTS_SCHEMA, invitations: V15_INVITATIONS_SCHEMA, history_markers: V15_MARKERS_SCHEMA,
  script_members: MEMBERS_SCHEMA, join_requests: JOIN_REQUESTS_SCHEMA
};
const OWNER_ACCOUNT_ID = "owner_account_id TEXT REFERENCES accounts(id)";
const V16_SCRIPTS_SCHEMA = V15_SCRIPTS_SCHEMA.replace(") STRICT", `, ${OWNER_ACCOUNT_ID}) STRICT`);
const SCRIPT_OWNER_INDEX = "CREATE INDEX scripts_by_owner ON scripts(owner_account_id, status) WHERE owner_account_id IS NOT NULL";
const V16_SCHEMAS = { ...V15_SCHEMAS, scripts: V16_SCRIPTS_SCHEMA };
const EDITORS_CAN_RESTORE = "editors_can_restore INTEGER NOT NULL DEFAULT 0 CHECK (editors_can_restore IN (0, 1))";
const V17_SCRIPTS_SCHEMA = V16_SCRIPTS_SCHEMA.replace(") STRICT", `, ${EDITORS_CAN_RESTORE}) STRICT`);
const TRANSFER_OFFERS_SCHEMA = `CREATE TABLE transfer_offers (
  id TEXT PRIMARY KEY NOT NULL,
  script_id TEXT NOT NULL REFERENCES scripts(name),
  from_account_id TEXT NOT NULL REFERENCES accounts(id),
  to_account_id TEXT NOT NULL REFERENCES accounts(id),
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('pending', 'accepted', 'declined', 'cancelled', 'replaced', 'expired', 'revoked')),
  resolved_at INTEGER,
  CHECK (from_account_id <> to_account_id),
  CHECK (expires_at > created_at),
  CHECK ((status = 'pending') = (resolved_at IS NULL))
) STRICT`;
const TRANSFER_OFFER_INDEX = "CREATE UNIQUE INDEX transfer_offers_pending ON transfer_offers(script_id) WHERE status = 'pending'";
const CREATE_TRANSFER_OFFERS = `${TRANSFER_OFFERS_SCHEMA}; ${TRANSFER_OFFER_INDEX}`;
const V17_SCHEMAS = { ...V16_SCHEMAS, scripts: V17_SCRIPTS_SCHEMA, transfer_offers: TRANSFER_OFFERS_SCHEMA };
// why: the check makes storage refuse any revocation that would leave a dead link's token readable.
const LINK_TOKEN = "link_token TEXT CHECK (link_token IS NULL OR (kind = 'link' AND revoked = 0))";
const V18_INVITATIONS_SCHEMA = V15_INVITATIONS_SCHEMA.replace(") STRICT", `, ${LINK_TOKEN}) STRICT`);
const V18_SCHEMAS = { ...V17_SCHEMAS, invitations: V18_INVITATIONS_SCHEMA };
const REMOVED_MEMBERS_SCHEMA = `CREATE TABLE removed_members (
  script_id TEXT NOT NULL REFERENCES scripts(name),
  account_id TEXT NOT NULL REFERENCES accounts(id),
  removed_at INTEGER NOT NULL,
  PRIMARY KEY (script_id, account_id)
) STRICT`;
const CURRENT_SCHEMAS = { ...V18_SCHEMAS, removed_members: REMOVED_MEMBERS_SCHEMA };
const BACKUP_BEFORE_UPGRADE = new Set([8, 15, 16, 17, 18]);

function schemasFor(version: number): Record<string, string> | undefined {
  if (version === 1) return V1_SCHEMAS;
  if (version === 2) return V2_SCHEMAS;
  if (version === 3) return V3_SCHEMAS;
  if (version === 4) return V4_SCHEMAS;
  if (version === 5) return V5_SCHEMAS;
  if (version === 6) return V6_SCHEMAS;
  if (version === 7) return V7_SCHEMAS;
  if (version === 8) return V8_SCHEMAS;
  if (version === 9) return V9_SCHEMAS;
  if (version === 10) return V10_SCHEMAS;
  if (version === 11) return V11_SCHEMAS;
  if (version === 12) return V12_SCHEMAS;
  if (version === 13) return V13_SCHEMAS;
  if (version === 14) return V14_SCHEMAS;
  if (version === 15) return V15_SCHEMAS;
  if (version === 16) return V16_SCHEMAS;
  if (version === 17) return V17_SCHEMAS;
  if (version === 18) return V18_SCHEMAS;
  if (version === STORAGE_VERSION) return CURRENT_SCHEMAS;
  return undefined;
}

function backfillCreationHashes(db: DatabaseSync): void {
  const rows = db.prepare("SELECT c.id, d.state FROM creations c JOIN documents d ON d.name = c.script").all();
  const update = db.prepare("UPDATE creations SET content_hash = ? WHERE id = ?");
  for (const row of rows) {
    if (typeof row.id === "string" && row.state instanceof Uint8Array) {
      update.run(createHash("sha256").update(row.state).digest(), row.id);
    }
  }
}

export function claimWriter(directory: string): DatabaseSync {
  let lock: DatabaseSync | undefined;
  try {
    mkdirSync(directory, { recursive: true, mode: 0o700 });
    lock = new DatabaseSync(join(directory, "relay-writer.sqlite"));
    lock.exec("BEGIN EXCLUSIVE");
    return lock;
  } catch (error) {
    lock?.close();
    if ((error as { errcode?: number }).errcode === 5) {
      throw new RelayError("Another relay already owns this data directory.");
    }
    throw new RelayError("Relay could not acquire the writer lock. Check data volume permissions.");
  }
}

export function verifyDatabase(db: DatabaseSync): number {
  const version = Number(db.prepare("PRAGMA user_version").get()?.user_version);
  const schemas = schemasFor(version);
  const index = (name: string) => db.prepare("SELECT sql FROM sqlite_schema WHERE name = ? AND type = 'index'").get(name)?.sql;
  if (db.prepare("PRAGMA application_id").get()?.application_id !== APPLICATION_ID ||
      !schemas || (version >= 16 && index("scripts_by_owner") !== SCRIPT_OWNER_INDEX) ||
      (version >= 17 && index("transfer_offers_pending") !== TRANSFER_OFFER_INDEX) ||
      Object.entries(schemas).some(([name, schema]) =>
        db.prepare("SELECT sql FROM sqlite_schema WHERE name = ? AND type = 'table'").get(name)?.sql !== schema)) {
    throw new RelayError("Relay database has an unrecognized identity or schema.");
  }
  if (db.prepare("PRAGMA quick_check(1)").get()?.quick_check !== "ok") {
    throw new RelayError("Relay database failed its integrity check.");
  }
  if (version >= 13 && db.prepare("SELECT 1 FROM scripts WHERE status = 'deleted' AND deleted_at IS NULL LIMIT 1").get()) {
    throw new RelayError("Relay database contains a deleted script without a deletion timestamp.");
  }
  return version;
}

export function verifyDurability(db: DatabaseSync): void {
  const journalMode = db.prepare("PRAGMA journal_mode").get()?.journal_mode;
  const synchronous = db.prepare("PRAGMA synchronous").get()?.synchronous;
  if (journalMode !== "wal" || synchronous !== 2) {
    throw new RelayError("Relay database requires WAL and synchronous=FULL.");
  }
}

function reserveDatabase(path: string): boolean {
  try {
    closeSync(openSync(path, "wx", 0o600));
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EEXIST") return false;
    throw error;
  }
}

export function storedDatabaseVersion(directory: string): number | undefined {
  try {
    const path = join(directory, DB_NAME);
    if (!statSync(path, { throwIfNoEntry: false })) return;
    using existing = new DatabaseSync(path, { readOnly: true, timeout: 5000 });
    return verifyDatabase(existing);
  } catch (error) {
    if (error instanceof RelayError) throw error;
    throw new RelayError("Relay database could not be opened or initialized. Check its integrity and data volume permissions.");
  }
}

export function openWriter(directory: string, backedUpVersion?: number): DatabaseSync {
  let db: DatabaseSync | undefined;
  try {
    mkdirSync(directory, { recursive: true, mode: 0o700 });
    const path = join(directory, DB_NAME);
    const created = reserveDatabase(path);
    let version = STORAGE_VERSION;
    if (!created) {
      using existing = new DatabaseSync(path, { readOnly: true, timeout: 5000 });
      version = verifyDatabase(existing);
      if (BACKUP_BEFORE_UPGRADE.has(version) && backedUpVersion !== version) {
        throw new RelayError(`Relay storage v${version} must be backed up before upgrading.`);
      }
    }
    db = new DatabaseSync(path, { timeout: 5000 });
    db.exec("PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL");
    verifyDurability(db);
    if (created) {
      db.exec(`BEGIN; PRAGMA application_id=${APPLICATION_ID}; ${V5_DOCUMENTS_SCHEMA}; ${V17_SCRIPTS_SCHEMA}; ${V4_CREATIONS_SCHEMA}; ${V18_INVITATIONS_SCHEMA}; ${CREATE_PICTURES}; ${CREATE_VERSIONS}; ${PASSWORD_SCHEMA}; ${DEVICE_INDEX}; ${VERSION_EDITORS_SCHEMA}; ${HISTORY_SNAPSHOTS_SCHEMA}; ${V15_MARKERS_SCHEMA}; ${CREATE_UPDATE_JOURNAL}; ${CREATE_ACCOUNTS}; ${CREATE_MEMBERSHIP}; ${SCRIPT_OWNER_INDEX}; ${CREATE_TRANSFER_OFFERS}; ${REMOVED_MEMBERS_SCHEMA}; PRAGMA user_version=${STORAGE_VERSION}; COMMIT`);
    } else if (version < STORAGE_VERSION) {
      db.exec("BEGIN IMMEDIATE");
      try {
        if (version < 4) {
          if (version === 1) db.exec(V4_CREATIONS_SCHEMA);
          if (version < 3) db.exec(CREATE_PICTURES);
          db.exec("ALTER TABLE scripts ADD COLUMN untouched INTEGER NOT NULL DEFAULT 0 CHECK (untouched IN (0, 1))");
          if (version >= 2) {
            db.exec("ALTER TABLE creations ADD COLUMN content_hash BLOB CHECK (content_hash IS NULL OR length(content_hash) = 32)");
            backfillCreationHashes(db);
          }
          db.exec("ALTER TABLE invitations ADD COLUMN role TEXT NOT NULL DEFAULT 'guest' CHECK (role IN ('owner', 'guest'))");
          db.exec("ALTER TABLE invitations ADD COLUMN creation_id TEXT REFERENCES creations(id)");
        }
        if (version < 5) db.exec(`ALTER TABLE documents ADD COLUMN ${VERSION_GENERATION}; ${CREATE_VERSIONS}`);
        if (version < 6) db.exec(`ALTER TABLE invitations ADD COLUMN ${INVITATION_KIND};
          ALTER TABLE invitations ADD COLUMN ${REVOCATION_REASON};
          UPDATE invitations SET kind = 'link' WHERE role = 'guest' AND label = 'Guest';
          ${PASSWORD_SCHEMA}`);
        if (version < 7) db.exec(`ALTER TABLE invitations ADD COLUMN ${PARENT_LINK}; ${DEVICE_INDEX}`);
        if (version === 6) {
          db.exec(`DELETE FROM invitations WHERE rowid IN (
            SELECT rowid FROM (
              SELECT rowid, row_number() OVER (PARTITION BY script ORDER BY revoked ASC, rowid DESC) AS position
              FROM invitations WHERE kind = 'device'
            ) WHERE position > ${MAX_DEVICE_CREDENTIALS_PER_SCRIPT}
          );
          UPDATE invitations AS device SET parent_link = (
            SELECT link.id FROM invitations AS link
            WHERE link.script = device.script AND link.kind = 'link' AND link.revoked = 0
            ORDER BY link.rowid DESC LIMIT 1
          ) WHERE device.kind = 'device' AND (device.revoked = 0 OR device.revocation_reason = 'password-changed');
          UPDATE invitations SET revoked = 1, revocation_reason = 'access-removed'
            WHERE kind = 'device' AND parent_link IS NULL AND (revoked = 0 OR revocation_reason = 'password-changed')`);
        }
        if (version < 8) db.exec(VERSION_EDITORS_SCHEMA);
        if (version < 9) db.exec(CREATE_HISTORY);
        if (version < 10) db.exec(`ALTER TABLE scripts ADD COLUMN ${EDITORS_CAN_NAME}`);
        if (version < 11) db.exec(`ALTER TABLE invitations ADD COLUMN ${ACCESS_LEVEL};
          UPDATE invitations SET access_level = 'owner' WHERE role = 'owner'`);
        if (version < 12) db.exec(CREATE_UPDATE_JOURNAL);
        if (version < 13) {
          db.exec(`ALTER TABLE scripts ADD COLUMN ${DELETED_AT}`);
          db.prepare("UPDATE scripts SET deleted_at = ? WHERE status = 'deleted'").run(Date.now());
        }
        if (version < 14) db.exec(`ALTER TABLE invitations ADD COLUMN ${ACCOUNT_ID};
          ALTER TABLE invitations ADD COLUMN ${ACCOUNT_DEVICE_ID};
          ALTER TABLE invitations ADD COLUMN ${ACCOUNT_GRANT};
          ${CREATE_ACCOUNTS}`);
        if (version < 15) db.exec(`ALTER TABLE scripts ADD COLUMN ${JOIN_POLICY};
          ALTER TABLE invitations ADD COLUMN ${APPROVED_JOIN};
          ALTER TABLE history_markers ADD COLUMN ${NAMED_BY};
          ${CREATE_MEMBERSHIP}`);
        if (version < 16) db.exec(`ALTER TABLE scripts ADD COLUMN ${OWNER_ACCOUNT_ID}; ${SCRIPT_OWNER_INDEX}`);
        if (version < 17) db.exec(`ALTER TABLE scripts ADD COLUMN ${EDITORS_CAN_RESTORE}; ${CREATE_TRANSFER_OFFERS}`);
        if (version < 18) db.exec(`ALTER TABLE invitations ADD COLUMN ${LINK_TOKEN}`);
        if (version < 19) db.exec(REMOVED_MEMBERS_SCHEMA);
        db.exec(`PRAGMA user_version=${STORAGE_VERSION}; COMMIT`);
      } catch (error) {
        db.exec("ROLLBACK");
        throw error;
      }
    }
    return db;
  } catch (error) {
    db?.close();
    if (error instanceof RelayError) throw error;
    throw new RelayError("Relay database could not be opened or initialized. Check its integrity and data volume permissions.");
  }
}
