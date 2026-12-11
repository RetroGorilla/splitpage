import { targetLengthOf } from "../../core/document/timing.ts";
import { changeSet } from "../session/change-set.ts";
import type { ChangeSet } from "../session/change-set.ts";
import type { Command, Plan } from "../session/document-session.ts";

function targetChange(): ChangeSet {
  return changeSet({ docFields: ["targetSeconds"], saveNow: true });
}

function paceChange(): ChangeSet {
  return changeSet({ docFields: ["wordsPerMinute"], saveNow: true });
}

export const WPM_MIN = 60;

export const WPM_MAX = 400;

export type DocumentSetting =
  | { readonly field: "targetSeconds"; readonly value: number | null }
  | { readonly field: "wordsPerMinute"; readonly value: number };

export function targetLengthSetting(seconds: number | null | undefined): DocumentSetting {
  return { field: "targetSeconds", value: seconds == null ? null : targetLengthOf({ targetSeconds: seconds }) };
}

export function wordsPerMinuteSetting(value: number): DocumentSetting | null {
  const wpm = Math.round(value);
  return isFinite(wpm) && wpm >= WPM_MIN && wpm <= WPM_MAX ? { field: "wordsPerMinute", value: wpm } : null;
}

export function targetLengthCommand(seconds: number | null | undefined): Command {
  const after = seconds == null ? null : targetLengthOf({ targetSeconds: seconds });
  return {
    name: "set-target-length",
    needs: "edit",
    plan: function (doc): Plan | null {
      if (targetLengthOf({ targetSeconds: doc["targetSeconds"] }) === after) return null;
      return {
        changes: targetChange(),
        apply: function (live) {
          if (after === null) Reflect.deleteProperty(live, "targetSeconds");
          else live["targetSeconds"] = after;
        }
      };
    }
  };
}

export function wordsPerMinuteCommand(value: number): Command {
  const wpm = Math.round(value);
  return {
    name: "set-words-per-minute",
    needs: "edit",
    plan: function (doc): Plan | null {
      if (!isFinite(wpm) || wpm < WPM_MIN || wpm > WPM_MAX || wpm === doc["wordsPerMinute"]) return null;
      return {
        changes: paceChange(),
        apply: function (live) { live["wordsPerMinute"] = wpm; }
      };
    }
  };
}
