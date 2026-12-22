import type { StampPorts } from "../../src/application/session/ports.ts";

export function bufferStamps(name: string, at: () => string = () => "2026-11-12T10:00:00.000Z"): StampPorts {
  return { clock: { nowIso: at }, editor: { name: () => name } };
}
