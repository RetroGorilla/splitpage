import type { DatabaseSync } from "node:sqlite";
import type { SharingPeople } from "../shared/collaboration-sharing.ts";
import { MEMBERSHIP_GRANT } from "./policy.ts";
import type { ScriptAccessLevel } from "./policy.ts";

export function scriptMembers(db: DatabaseSync) {
  const owner = db.prepare("SELECT owner_account_id FROM scripts WHERE name = ?");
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
  const memberGrants = `script = ? AND account_id = ? AND account_grant = '${MEMBERSHIP_GRANT}' AND revoked = 1`;
  const removedMember = db.prepare(`SELECT 1 FROM invitations WHERE ${memberGrants} AND revocation_reason = 'access-removed' LIMIT 1`);
  const clearReasons = db.prepare(`UPDATE invitations SET revocation_reason = NULL WHERE ${memberGrants}`);

  function put(script: string, accountId: string, level: ScriptAccessLevel): boolean {
    const now = Date.now();
    return putMember.run(script, level, now, now, accountId).changes !== 0;
  }

  return {
    level: (script: string, accountId: string) =>
      member.get(script, accountId)?.access_level as ScriptAccessLevel | undefined,
    list: (script: string): SharingPeople["members"] => members.all(script).map(row => ({
      accountId: String(row.account_id), displayName: String(row.display_name), level: row.access_level as ScriptAccessLevel
    })),
    put,
    // why: an older copy sends its link by itself, so only the owner can bring back someone they removed
    join: (script: string, accountId: string, level: ScriptAccessLevel) =>
      !removedMember.get(script, accountId) && put(script, accountId, level),
    remove: (script: string, accountId: string) => removeMember.run(script, accountId).changes !== 0,
    leave(script: string, accountId: string): "left" | "owner" {
      if (owner.get(script)?.owner_account_id === accountId) return "owner";
      if (removeMember.run(script, accountId).changes !== 0) {
        revokeMember.run(script, accountId);
        // why: the credentials a removal revoked are the only record of it, so leaving clears their reason
        clearReasons.run(script, accountId);
      }
      return "left";
    },
    revokeCredentials(script: string, accountId: string): void {
      revokeMember.run(script, accountId);
    }
  };
}
