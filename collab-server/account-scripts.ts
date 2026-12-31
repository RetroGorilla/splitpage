import type { DatabaseSync } from "node:sqlite";
import * as Y from "yjs";
import type { ScriptAccessLevel } from "./policy.ts";

const MAX_TITLE_LENGTH = 300;

export interface AccountScript {
  readonly scriptId: string;
  readonly title: string;
  readonly level: ScriptAccessLevel;
  readonly editedAt: number | null;
}

function titleOf(doc: Y.Doc): string | undefined {
  const title = doc.getMap("meta").get("title");
  return title instanceof Y.Text ? title.toString().slice(0, MAX_TITLE_LENGTH) : undefined;
}

export function accountScripts(db: DatabaseSync, openDocument: (script: string) => Y.Doc | undefined) {
  const scripts = db.prepare(`SELECT s.name, d.version_generation AS generation,
      CASE WHEN s.owner_account_id = ?1 THEN 'owner' ELSE m.access_level END AS level,
      (SELECT created_at FROM history_snapshots AS cut WHERE cut.script = s.name ORDER BY sequence DESC LIMIT 1) AS edited_at
    FROM scripts AS s
    LEFT JOIN script_members AS m ON m.script_id = s.name AND m.account_id = ?1
    LEFT JOIN documents AS d ON d.name = s.name
    WHERE s.status = 'active' AND (s.owner_account_id = ?1 OR m.account_id IS NOT NULL)
    ORDER BY s.name`);
  const savedState = db.prepare("SELECT state FROM documents WHERE name = ?");
  const savedTitles = new Map<string, { generation: number; title: string }>();

  function savedTitle(script: string, generation: number): string {
    const cached = savedTitles.get(script);
    if (cached?.generation === generation) return cached.title;
    const state = savedState.get(script)?.state;
    if (!(state instanceof Uint8Array)) return "";
    const doc = new Y.Doc();
    let title = "";
    try {
      Y.applyUpdate(doc, state);
      title = titleOf(doc) ?? "";
    } catch {
      // why: one script that cannot be read must not hide the others.
    } finally { doc.destroy(); }
    savedTitles.set(script, { generation, title });
    return title;
  }

  return (accountId: string): AccountScript[] => scripts.all(accountId).map(row => {
    const scriptId = String(row.name);
    const live = openDocument(scriptId);
    return {
      scriptId,
      title: (live && titleOf(live)) ?? savedTitle(scriptId, Number(row.generation)),
      level: row.level as ScriptAccessLevel,
      editedAt: typeof row.edited_at === "number" ? row.edited_at : null
    };
  });
}
