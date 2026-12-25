export const GUARD_ENV = "SPLITPAGE_DOCUMENT_GUARD";

export function guardAsked(env) {
  return env[GUARD_ENV] === "1";
}

export const GUARDED_WRITE = /DocumentWriteError/;

export function guardedWrites(consoleLines) {
  return consoleLines.filter((l) => GUARDED_WRITE.test(l));
}
