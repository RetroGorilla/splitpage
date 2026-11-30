import { registryCompletion, registryCompletionOf, registryEntryOf } from "../../core/production/records.ts";
import type { RegistryCompletion } from "../../core/production/records.ts";
import type { TagCategoryId } from "../../core/document/tags.ts";
import type { TagDraftPorts } from "./ports.ts";

type Draft<T> = T & { suggestion: RegistryCompletion | null; dismissed: string | null };
type Registry = Parameters<typeof registryCompletion>[0];
type Acceptance = {
  readonly typed: string;
  readonly fallbackName: string;
  readonly shown: RegistryCompletion | null;
  readonly readRegistry: () => Registry;
  readonly refreshStale: () => void;
  readonly commit: (name: string, completion: string | null) => void;
};

export function createTagDraft<T extends { cat: TagCategoryId }>(ports: TagDraftPorts<T>) {
  let current: Draft<T> | null = null;

  function start(state: T): Draft<T> {
    current = { ...state, suggestion: null, dismissed: null };
    return current;
  }

  function end(reason: "cancel" | "detach" | "accept" = "cancel"): void {
    const draft = current;
    current = null;
    ports.onEnd(draft, reason);
  }

  function update(draft: Draft<T>, typed: string | null): RegistryCompletion | null {
    if (typed === null || draft.dismissed === typed) {
      draft.suggestion = null;
    } else {
      if (ports.resetDismissalOnChange) draft.dismissed = null;
      draft.suggestion = registryCompletion(ports.candidates(draft), draft.cat, typed);
    }
    return draft.suggestion;
  }

  function dismiss(draft: Draft<T>, typed: string): void {
    draft.dismissed = typed;
  }

  function accept(draft: Draft<T>, { typed, fallbackName, shown, readRegistry, refreshStale, commit }: Acceptance): void {
    const completion = shown ? registryCompletionOf(readRegistry(), draft.cat, typed, shown.name) : null;
    if (shown && !completion) { refreshStale(); return; }
    end("accept");
    const name = completion ?? registryEntryOf(readRegistry(), draft.cat, fallbackName)?.name ?? fallbackName;
    commit(name, completion);
  }

  return { current: () => current, start, end, update, dismiss, accept };
}
