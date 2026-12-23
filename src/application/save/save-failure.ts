const REMOTE_PREFIX = /^Error invoking remote method '[^']*': (?:[A-Za-z]*Error: )?/;

function reasonFor(cause: string, name: string): string {
  if (/^(?:EPERM|EBUSY|EROFS)\b/.test(cause)) return name + " is read-only or in use by another program";
  if (/^EACCES\b/.test(cause)) return "Splitpage does not have permission to write " + name;
  if (/^(?:ENOENT|ENOTDIR|ENODEV|ENXIO)\b/.test(cause)) return "the folder or drive " + name + " was in is gone";
  if (/^(?:ENOSPC|EDQUOT)\b/.test(cause)) return "the disk is full";
  if (cause.startsWith("This file is kept by a shared script")) return "a shared script keeps this file";
  return name + " could not be written";
}

// why: the desktop hands a failure on in Electron's own words, with the system's error code and both file paths
export function saveFailureReason(message: string, name: string): string {
  return REMOTE_PREFIX.test(message) ? reasonFor(message.replace(REMOTE_PREFIX, ""), name) : message;
}
