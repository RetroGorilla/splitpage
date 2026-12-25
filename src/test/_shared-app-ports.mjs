import { migrateRows } from "../bootstrap/document-ports.ts";
import { fromHtml } from "../bootstrap/richtext.ts";
import { notices } from "../bootstrap/wiring/ports/effects.ts";
import { sharedCommandRefusalNotice } from "../bootstrap/wiring/ports/shared-command-notices.ts";
import { openingStatus } from "../bootstrap/wiring/ports/transitions.ts";
import { currentCapabilities } from "../bootstrap/wiring/session-owner.ts";

export function sharedAppPorts() {
  const capabilities = currentCapabilities(), errors = [];
  let serial = 0;
  const ports = {
    opening: openingStatus, commandRefused: sharedCommandRefusalNotice(notices), refusal: () => null, settle: () => {}, detach: () => {},
    bindings: { enter: () => {}, settle: () => null, leave: () => {} },
    common: { edit: capabilities.edit, comment: capabilities.edit }, standalone: capabilities, migrate: migrateRows,
    docId: () => "d" + String(++serial).padStart(32, "0"), editor: () => "Editor", structure: { cells: fromHtml },
    report: error => errors.push(error), timers: { now: Date.now, start: setTimeout, stop: clearTimeout }, now: Date.now
  };
  return { ports, errors };
}
