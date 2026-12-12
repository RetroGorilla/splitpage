import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { convertGalleryHead } from "../src/adapters/collab/native/convert-gallery.ts";
import { backupRelay, verifyCopy } from "../collab-server/backup.ts";
import { claimWriter, DB_NAME, openWriter, STORAGE_VERSION, storedDatabaseVersion } from "../collab-server/storage.ts";

function digest(db) {
  const hash = createHash("sha256");
  for (const { name, state } of db.prepare("SELECT name, state FROM documents ORDER BY name").iterate()) {
    hash.update(JSON.stringify(name)).update(createHash("sha256").update(state).digest());
  }
  return hash.digest("hex");
}

export async function convertRelay(directory, mode, archive) {
  if (!["check", "apply", "rollback"].includes(mode) || (mode === "rollback" &&
      (!archive || basename(archive) !== archive || !/^relay-[-\w.]+\.backup$/.test(archive)))) throw new Error("Expected check, apply or rollback <backup name>");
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
    if (mode === "rollback") {
      const folder = join(directory, "backups", archive);
      if (readFileSync(join(folder, "converted.sha256"), "utf8") !== digest(db)) throw new Error("Converted heads have changed");
      using source = new DatabaseSync(join(folder, DB_NAME), { readOnly: true });
      for (const { name, state } of source.prepare("SELECT name, state FROM documents").iterate()) set.run(state, name);
      verifyCopy(source, db);
    } else {
      if (mode === "apply") archive = await backupRelay({ SPLITPAGE_DATA_DIR: directory, SPLITPAGE_BACKUP_KEEP: String(Number.MAX_SAFE_INTEGER) });
      for (const { name } of rows) {
        const bytes = convertGalleryHead(get.get(name).state);
        if (mode === "apply") set.run(bytes, name);
      }
      if (mode === "apply") writeFileSync(join(directory, "backups", archive, "converted.sha256"), digest(db), { flag: "wx", flush: true });
    }
    db.exec("COMMIT");
    return { scripts: rows.length, archive };
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}

if (import.meta.main) {
  const [, , mode, directory, archive] = process.argv;
  if (!directory) throw new Error("Specify the stopped relay directory");
  console.log(await convertRelay(directory, mode, archive));
}
