import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { zstdDecompressSync } from "node:zlib";
import { convertGalleryHead, returningGalleryCopy } from "../src/adapters/collab/native/convert-gallery.ts";
import { backupRelay, verifyCopy } from "../collab-server/backup.ts";
import { claimWriter, DB_NAME, openWriter, STORAGE_VERSION, storedDatabaseVersion } from "../collab-server/storage.ts";

function digest(db) {
  const hash = createHash("sha256");
  for (const { name, state } of db.prepare("SELECT name, state FROM documents ORDER BY name").iterate()) {
    hash.update(JSON.stringify(name)).update(createHash("sha256").update(state).digest());
  }
  return hash.digest("hex");
}

function conversionBackup(directory, archive, current) {
  if (!archive || basename(archive) !== archive || !/^relay-[-\w.]+\.backup$/.test(archive)) throw new Error("Expected a conversion backup name");
  const folder = join(directory, "backups", archive);
  if (readFileSync(join(folder, "converted.sha256"), "utf8") !== digest(current)) throw new Error("Converted heads have changed");
  return new DatabaseSync(join(folder, DB_NAME), { readOnly: true });
}

export function checkReturningDevice(directory, archive, script, state) {
  using current = new DatabaseSync(join(directory, DB_NAME), { readOnly: true });
  using db = conversionBackup(directory, archive, current);
  const row = db.prepare("SELECT state FROM documents WHERE name = ?").get(script);
  if (!row) throw new Error("Unknown script");
  return returningGalleryCopy(row.state, state);
}

function* historyCuts(db, script) {
  for (const row of db.prepare("SELECT format, encoded_snapshot FROM history_snapshots WHERE script = ? ORDER BY sequence").iterate(script)) {
    if (row.format !== "yjs-v2+zstd") throw new Error("Unknown history format");
    yield zstdDecompressSync(row.encoded_snapshot);
  }
}

export async function convertRelay(directory, mode, archive) {
  if (!["check", "apply", "rollback"].includes(mode)) throw new Error("Expected check, apply or rollback <backup name>");
  if (storedDatabaseVersion(directory) !== STORAGE_VERSION) throw new Error("Expected an existing current relay database");
  using lock = claimWriter(directory);
  if (!lock.isTransaction) throw new Error("Relay lock lost");
  using db = openWriter(directory);
  db.exec("BEGIN IMMEDIATE");
  try {
    if (db.prepare("SELECT 1 FROM update_journal UNION ALL SELECT 1 FROM update_quarantine LIMIT 1").get()) throw new Error("Unresolved relay updates");
    const rows = db.prepare("SELECT name FROM documents ORDER BY name").all();
    const get = db.prepare("SELECT state FROM documents WHERE name = ?");
    const set = db.prepare("UPDATE documents SET state = ? WHERE name = ?");
    let cuts = 0;
    if (mode === "rollback") {
      using source = conversionBackup(directory, archive, db);
      for (const { name, state } of source.prepare("SELECT name, state FROM documents").iterate()) set.run(state, name);
      verifyCopy(source, db);
    } else {
      if (mode === "apply") archive = await backupRelay({ SPLITPAGE_DATA_DIR: directory, SPLITPAGE_BACKUP_KEEP: String(Number.MAX_SAFE_INTEGER) });
      for (const { name } of rows) {
        const converted = convertGalleryHead(get.get(name).state, historyCuts(db, name));
        cuts += converted.cuts;
        if (mode === "apply") set.run(converted.state, name);
      }
      if (mode === "apply") writeFileSync(join(directory, "backups", archive, "converted.sha256"), digest(db), { flag: "wx", flush: true });
    }
    db.exec("COMMIT");
    return { scripts: rows.length, archive, cuts };
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}

if (import.meta.main) {
  const [, , mode, directory, archive, script, device] = process.argv;
  if (!directory) throw new Error("Specify the stopped relay directory");
  if (mode === "check-device") console.log(checkReturningDevice(directory, archive, script, readFileSync(device)));
  else console.log(await convertRelay(directory, mode, archive));
}
