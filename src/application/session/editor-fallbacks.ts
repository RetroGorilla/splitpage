import type { KeyValueStorage } from "../recovery/conflict-stash.ts";

export type EditorFallbackRoute = "open" | "disk" | "reload" | "recovery" | "leave-shared" | "recover-shared-entry";

export interface EditorFallbackFailure {
  readonly error: unknown;
  readonly stage: "preparing" | "binding" | "starting";
}

type EditorFallbackRecord = {
  readonly date: string;
  readonly version: string;
  readonly route: EditorFallbackRoute;
  readonly name: string;
  readonly message: string;
};

const KEY = "splitpage-editor-fallbacks";
const LIMIT = 20;

const ERROR_NAMES = Object.freeze([
  "AggregateError", "DataCloneError", "Error", "InvalidStateError", "NotSupportedError", "QuotaExceededError",
  "RangeError", "ReferenceError", "SecurityError", "SyntaxError", "TypeError"
]);

// why: library and browser errors can include document values, filenames or addresses.
const SAFE_MESSAGES = Object.freeze([
  "Conversion needs a creation id, a time and a writer",
  "Conversion needs a validated script",
  "Duplicated, missing or malformed document identity",
  "Expected a converted script",
  "Expected a document record",
  "Expected document records",
  "Invalid production tag",
  "The script holds more blocks than a first rank can number",
  "The solo Format 4 session was not built"
]);

const STAGE_MESSAGES = Object.freeze({
  preparing: "Could not prepare the newer editor.",
  binding: "Could not bind the newer editor.",
  starting: "Could not start the newer editor."
});

function safeReason({ error, stage }: EditorFallbackFailure): Pick<EditorFallbackRecord, "name" | "message"> {
  try {
    if (error && typeof error === "object") {
      const { name, message } = error as Partial<Error>;
      return {
        name: name && ERROR_NAMES.includes(name) ? name : "Error",
        message: message && SAFE_MESSAGES.includes(message) ? message : STAGE_MESSAGES[stage]
      };
    }
  } catch { }
  return { name: "Error", message: STAGE_MESSAGES[stage] };
}

export function createEditorFallbacks(ports: {
  readonly storage: () => Pick<KeyValueStorage, "getItem" | "setItem">;
  readonly now: () => Date;
  readonly version: () => string;
  readonly notice: (message: string) => void;
}) {
  const noticed = new WeakSet<object>();
  return function recordFallback(opening: object, route: EditorFallbackRoute, failure: EditorFallbackFailure): void {
    const reason = safeReason(failure);
    try {
      const storage = ports.storage();
      const saved = storage.getItem(KEY);
      let previous: unknown;
      try { previous = JSON.parse(saved ?? "null"); } catch { }
      const record: EditorFallbackRecord = { date: ports.now().toISOString(), version: ports.version(), route, ...reason };
      const recent = Array.isArray(previous) ? previous.slice(1 - LIMIT) : [];
      storage.setItem(KEY, JSON.stringify([...recent, record]));
    } catch { }
    if (noticed.has(opening)) return;
    noticed.add(opening);
    const reopen = !SAFE_MESSAGES.includes(reason.message) && (route === "open" || route === "disk" || route === "reload");
    try {
      ports.notice("This script is open in the older editor. Your text is safe." +
        (reopen ? " Reopening it may bring back the newer editor." : ""));
    } catch { }
  };
}
