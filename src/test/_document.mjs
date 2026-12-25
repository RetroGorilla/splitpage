import { preferencesStarted, startPreferences } from "../bootstrap/wiring/preferences-owner.ts";
import { locationStarted, startLocation } from "../bootstrap/wiring/location-owner.ts";
import { migrateRows } from "../bootstrap/document-ports.ts";
import { adoptReplacement, currentDocument, projectedSession, standaloneSession, sessionStarted } from "../bootstrap/wiring/session-owner.ts";
import { appSessionDeps } from "./_app-session.mjs";
import { startTestSession } from "./_session.mjs";
import { savesStarted, startSaves } from "../bootstrap/wiring/save-owners.ts";
import { createSessionCapabilities } from "../application/session/capabilities.ts";

function asGiven(doc) {
  return doc;
}

function startSession() {
  if (!preferencesStarted()) startPreferences();
  if (!locationStarted()) startLocation();
  startTestSession(Object.assign(appSessionDeps(), { entry: asGiven }));
}

export function loadTestDocument(doc) {
  if (!sessionStarted()) startSession();
  if (!savesStarted()) {
    startSaves({
      capability: createSessionCapabilities("standalone", { edit: () => ({ allowed: true }), comment: () => ({ allowed: true }) }),
      destination: () => null,
      keyOf: () => ({ owner: null, name: "document-only test" }),
      obsolete: () => {},
      ownership: {
        capture: () => { throw new Error("A document-only test must provide save ownership before writing"); },
        stillOwns: () => false
      },
      autosave: { enabledAtStart: () => false, changed: () => {} }
    }, {
      start: () => { throw new Error("A document-only test must provide timers before scheduling autosave"); },
      stop: () => {}
    });
  }
  if (projectedSession()) adoptReplacement(Array.isArray(doc?.rows) ? doc : migrateRows(doc));
  else standaloneSession().adopt(doc);
  return doc;
}

export function withState(s, fn) {
  const was = currentDocument();
  loadTestDocument(s);
  try { return fn(s); } finally { loadTestDocument(was); }
}
