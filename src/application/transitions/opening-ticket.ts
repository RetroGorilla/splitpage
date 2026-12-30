import type { Operations } from "../session/operation.ts";
import type { OpeningProtection, OpeningTicket } from "./ports.ts";

interface OpeningCancellation {
  readonly signal: OpeningTicket["signal"];
  readonly abort: () => void;
}

export function createOpeningTickets(operations: Operations, edits: () => number, settle: () => void, cancellation: () => OpeningCancellation) {
  let latest: OpeningCancellation | null = null;
  let userRead = 0;
  let latestIsUser = false;
  let choices = 0, reading = 0, landed = 0;
  const chosen = new WeakMap<OpeningProtection, number>();

  function fileLanded(): number {
    landed = Math.max(landed, reading);
    return landed;
  }

  function invalidate(): void {
    latest?.abort();
    latest = null;
    latestIsUser = false;
  }

  function bytesRead(kind?: "automatic", protection?: OpeningProtection): OpeningTicket {
    const choice = (protection && chosen.get(protection)) ?? ++choices;
    if (choice < landed) {
      const over = cancellation();
      over.abort();
      return { signal: over.signal };
    }
    reading = choice;
    invalidate();
    latest = cancellation();
    latestIsUser = kind !== "automatic";
    if (latestIsUser) userRead++;
    return { signal: latest.signal };
  }

  function protect(kind?: "automatic"): OpeningProtection {
    settle();
    const context = operations.capture();
    const changes = edits();
    const beforeUserRead = latestIsUser ? null : userRead;
    const protection: OpeningProtection = () => {
      if (!operations.stillOwns(context)) return "superseded";
      if (kind === "automatic" && beforeUserRead !== userRead) return "superseded";
      settle();
      return changes !== edits() ? "edited" : null;
    };
    chosen.set(protection, ++choices);
    return protection;
  }

  return { bytesRead, protect, invalidate, fileLanded, choices: () => choices };
}

export function projectReadAdmission(bytesRead: () => OpeningTicket) {
  let ticket: OpeningTicket | undefined;
  const current = () => !ticket?.signal.aborted;

  return {
    current,
    admit: (permitted: () => boolean) => {
      if (!current() || !permitted()) return null;
      ticket ??= bytesRead();
      return current() ? { signal: ticket.signal, permitted } : null;
    }
  };
}
