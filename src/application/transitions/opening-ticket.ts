import type { Operations } from "../session/operation.ts";
import type { OpeningTicket } from "./ports.ts";

export function createOpeningTickets(operations: Operations, edits: () => number, settle: () => void) {
  let sequence = 0;
  let latest: AbortController | null = null;

  function invalidate(): void {
    latest?.abort();
    latest = null;
  }

  function begin(): OpeningTicket {
    invalidate();
    settle();
    const turn = ++sequence;
    const controller = new AbortController();
    latest = controller;
    const context = operations.capture();
    const changes = edits();
    return {
      signal: controller.signal,
      check: (protectEdits = false) => {
        if (turn !== sequence || controller.signal.aborted || !operations.stillOwns(context)) return "superseded";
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
