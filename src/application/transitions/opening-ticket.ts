import type { Operations } from "../session/operation.ts";
import type { OpeningProtection, OpeningTicket } from "./ports.ts";

interface OpeningCancellation {
  readonly signal: OpeningTicket["signal"];
  readonly abort: () => void;
}

export function createOpeningTickets(operations: Operations, edits: () => number, settle: () => void, cancellation: () => OpeningCancellation) {
  let latest: OpeningCancellation | null = null;

  function invalidate(): void {
    latest?.abort();
    latest = null;
  }

  function bytesRead(): OpeningTicket {
    invalidate();
    latest = cancellation();
    return { signal: latest.signal };
  }

  function protect(): OpeningProtection {
    settle();
    const context = operations.capture();
    const changes = edits();
    return () => {
      if (!operations.stillOwns(context)) return "superseded";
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
