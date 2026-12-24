import type { Operations } from "../session/operation.ts";
import type { OpeningTicket } from "./ports.ts";

interface OpeningCancellation {
  readonly signal: OpeningTicket["signal"];
  readonly abort: () => void;
}

export function createOpeningTickets(operations: Operations, edits: () => number, settle: () => void, cancellation: () => OpeningCancellation) {
  let sequence = 0;
  let latest: OpeningCancellation | null = null;
  const documentLifetime = operations.documentLifetime ?? (() => operations.capture().epoch);

  function invalidate(): void {
    latest?.abort();
    latest = null;
  }

  function begin(): OpeningTicket {
    invalidate();
    settle();
    const turn = ++sequence;
    const controller = cancellation();
    latest = controller;
    const context = operations.capture();
    const documentAtStart = operations.documentLifetime?.() ?? context.epoch;
    const changes = edits();
    return {
      signal: controller.signal,
      check: (protectEdits = false) => {
        if (turn !== sequence || controller.signal.aborted) return "superseded";
        // why: Save As can give the live script a new file and ID while an ordinary open waits for its bytes
        const same = protectEdits ? operations.stillOwns(context) : documentLifetime() === documentAtStart;
        if (!same) return "superseded";
        if (protectEdits) {
          settle();
          if (changes !== edits()) return "edited";
        }
        return null;
      }
    };
  }

  return { begin, invalidate };
}
