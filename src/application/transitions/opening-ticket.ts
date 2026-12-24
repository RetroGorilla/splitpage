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

  function invalidate(): void {
    latest?.abort();
    latest = null;
    latestIsUser = false;
  }

  function bytesRead(kind?: "automatic"): OpeningTicket {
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
    return () => {
      if (!operations.stillOwns(context)) return "superseded";
      if (kind === "automatic" && beforeUserRead !== userRead) return "superseded";
      settle();
      return changes !== edits() ? "edited" : null;
    };
  }

  return { bytesRead, protect, invalidate };
}

export function projectReadAdmission(bytesRead: () => OpeningTicket) {
  let ticket: OpeningTicket | undefined;
  const current = () => !ticket?.signal.aborted;

  return {
    current,
    admit: (permitted: () => boolean) => {
      if (!current() || !permitted()) return null;
      ticket ??= bytesRead();
      return { signal: ticket.signal, permitted };
    }
  };
}
