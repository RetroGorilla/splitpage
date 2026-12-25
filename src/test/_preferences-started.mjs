import { saveAuthorName as saveAuthorNameWith } from "../application/comment-author.ts";
import { preferences, startPreferences } from "../bootstrap/wiring/preferences-owner.ts";

startPreferences();

export function saveAuthorName(name) { saveAuthorNameWith(preferences(), name); }
