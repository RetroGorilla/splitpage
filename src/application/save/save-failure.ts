const REMOTE_PREFIX = /^Error invoking remote method '[^']*': (?:[A-Za-z]*Error: )?/;

const REASONS: readonly (readonly [RegExp, (name: string) => string])[] = Object.freeze([
  [/^(?:EPERM|EBUSY|EROFS)\b/, (name: string) => name + " is read-only or in use by another program"],
  [/^EACCES\b/, (name: string) => "Splitpage does not have permission to write " + name],
  [/^(?:ENOENT|ENOTDIR|ENODEV|ENXIO)\b/, (name: string) => "the folder or drive " + name + " was in is gone"],
  [/^(?:ENOSPC|EDQUOT)\b/, () => "the disk is full"],
  [/^This file is kept by a shared script/, () => "a shared script keeps this file"]
] as const);

// why: the desktop hands a failure on in Electron's own words, with the system's error code and both file paths
export function saveFailureReason(message: string, name: string): string {
  if (!REMOTE_PREFIX.test(message)) return message;
  const cause = message.replace(REMOTE_PREFIX, "");
  const known = REASONS.find(([pattern]) => pattern.test(cause));
  return known ? known[1](name) : name + " could not be written";
}
