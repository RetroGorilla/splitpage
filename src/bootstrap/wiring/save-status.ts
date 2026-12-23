import { documentIdentity } from "./ports/document-identity-controls.ts";
import type { Refusal } from "../../application/actions.ts";
import { mountSaveStatus } from "../../features/title/save-status.ts";
import { showRefusal as showRefusalNotice } from "../../features/title/refusal.ts";
import type { DocumentIdentitySync, SaveStatusListeners, SaveStatusMount } from "../../features/title/ports.ts";
import { owned } from "../../features/routing/owned.ts";
import { collaboration } from "./ports/collaboration.ts";
import { notices } from "./ports/effects.ts";
import { place } from "./ports/location.ts";
import { saveStatusPreferences } from "./ports/preferences.ts";
import { autoSaves, saves } from "./ports/saving.ts";
import { draftChanges } from "./ports/startup.ts";
import { openBoxes } from "./save-owners.ts";

const saveStatus = owned<SaveStatusMount>();

export function mountSaveStatusFeature(identity: DocumentIdentitySync = { sync: () => documentIdentity.syncDocIdentity() }): SaveStatusMount {
  return saveStatus.replace(() => mountSaveStatus({
    saves,
    openBoxes,
    autoSave: autoSaves,
    place,
    preferences: saveStatusPreferences,
    notices,
    drafts: draftChanges,
    identity,
    collaboration
  }));
}

export const stopSaveStatusFeature = saveStatus.stop;

export function updateSaveStatus(): void {
  saveStatus.owner()?.refresh();
}

export function showDownloaded(): void {
  saveStatus.owner()?.downloaded();
}

export function showRefusal(refusal: Refusal): void {
  showRefusalNotice(notices, refusal);
}

export function saveStatusListeners(): SaveStatusListeners {
  return {
    paint: () => { saveStatus.owner()?.listeners().paint(); },
    save: (change) => { saveStatus.owner()?.listeners().save(change); },
    location: (change) => { saveStatus.owner()?.listeners().location(change); },
    preference: (change) => { saveStatus.owner()?.listeners().preference(change); },
    collaboration: () => { saveStatus.owner()?.listeners().collaboration(); }
  };
}
