import { cappedText, escapeHtml } from "../../core/document/text-policy.ts";

export type TypedWrite = "saved" | "kept" | "gone";

export function heldWrite(run: { readonly held: boolean }): TypedWrite {
  return run.held ? "kept" : "saved";
}

export function isHeld(wrote: TypedWrite | null): boolean {
  return wrote === "kept";
}

export type TypedSave = (text: string, quiet: boolean) => TypedWrite;

export interface TypedDraft {
  readonly box: string;
  readonly record: string;
  readonly text: string;
}

export interface TypedDrafts {
  readonly submit: (box: string, record: string, text: string, save: TypedSave, quiet?: boolean, from?: string) => TypedWrite;
  readonly draft: (box: string, record: string) => string | null;
  readonly drop: (box: string, record: string) => void;
  readonly revise: (box: string, record: string, text: string, drawn: string, from?: string) => void;
  readonly from: (box: string, record: string) => string | null;
  readonly hidden: (rendered: (draft: TypedDraft) => boolean, exists: (draft: TypedDraft) => boolean) => readonly TypedDraft[];
  readonly held: () => readonly TypedDraft[];
  readonly refused: (box: string, record: string) => boolean;
  readonly orphans: () => readonly TypedDraft[];
  readonly letGo: (stored: (draft: TypedDraft) => boolean) => void;
  readonly dismiss: (box: string, record: string) => void;
  readonly follow: (settledId: (record: string) => string) => void;
  readonly clear: () => void;
}

export interface HeldNames {
  readonly box: string;
  readonly max: number;
  readonly stored: (record: string) => string | null;
}

const keyOf = (box: string, record: string): string => JSON.stringify([box, record]);

const plain = (draft: TypedDraft): TypedDraft => ({ box: draft.box, record: draft.record, text: draft.text });

export function createTypedDrafts(boxes: readonly string[], gone: (draft: TypedDraft) => void,
  changed: (box: string, record: string, text: string | null) => void = () => {}, names: HeldNames | null = null): TypedDrafts {
  const held = new Map<string, TypedDraft>(), orphaned = new Map<string, TypedDraft>(), typedOver = new Map<string, string>();
  const submitting = new Set<string>(), refused = new Set<string>();
  function forget(key: string): void {
    held.delete(key);
    refused.delete(key);
    typedOver.delete(key);
  }
  function hold(draft: TypedDraft, over: string | undefined): void {
    const key = keyOf(draft.box, draft.record);
    held.set(key, draft);
    if (over !== undefined) typedOver.set(key, over);
  }
  const textOf = (box: string, record: string): string | null => held.get(keyOf(box, record))?.text ?? null;
  function settle(draft: TypedDraft, outcome: TypedWrite, over = typedOver.get(keyOf(draft.box, draft.record))): TypedWrite {
    const key = keyOf(draft.box, draft.record);
    if (isHeld(outcome)) { hold(draft, over); refused.add(key); return outcome; }
    forget(key);
    if (outcome === "saved") { orphaned.delete(key); return outcome; }
    const text = plain(draft);
    const told = orphaned.has(key);
    orphaned.set(key, text);
    if (!told) gone(text);
    return outcome;
  }
  function end(box: string, record: string): void {
    forget(keyOf(box, record));
    orphaned.delete(keyOf(box, record));
    changed(box, record, null);
  }
  // why: a name nobody can finish or clear any more would stop every restore, so only this decides if one still counts
  function weighNames(): void {
    for (const draft of [...held.values()]) {
      if (draft.box !== names?.box || submitting.has(keyOf(draft.box, draft.record))) continue;
      const name = cappedText(draft.text, names.max), stored = names.stored(draft.record);
      if (!name || name === stored || draft.text === stored) { end(draft.box, draft.record); continue; }
      if (stored !== null) continue;
      settle(draft, "gone");
      changed(draft.box, draft.record, null);
    }
  }
  return {
    submit: (box, record, text, save, quiet = false, from) => {
      if (!boxes.includes(box)) throw new Error("typed drafts: undeclared box " + box);
      const key = keyOf(box, record), over = from ?? typedOver.get(key);
      forget(key);
      submitting.add(key);
      try { return settle({ box, record, text }, save(text, quiet), over); }
      finally { submitting.delete(key); changed(box, record, textOf(box, record)); }
    },
    draft: (box, record) => { if (box === names?.box) weighNames(); return textOf(box, record); },
    drop: end,
    from: (box, record) => typedOver.get(keyOf(box, record)) ?? null,
    revise: (box, record, text, drawn, from) => {
      const key = keyOf(box, record), before = textOf(box, record);
      if (submitting.has(key)) return;
      if (text === drawn) forget(key);
      // why: a co-writer's save moves the drawn text, and the words were typed over the one before it
      else hold({ box, record, text }, from ?? typedOver.get(key) ?? drawn);
      if (textOf(box, record) !== before) changed(box, record, textOf(box, record));
    },
    hidden: (rendered, exists) => {
      weighNames();
      for (const draft of [...held.values()]) if (draft.box !== names?.box && !exists(draft)) settle(draft, "gone");
      return [...orphaned.values(), ...[...held.values()].filter(draft => !rendered(draft))];
    },
    held: () => { weighNames(); return [...held.values()].map(plain); },
    refused: (box, record) => { if (box === names?.box) weighNames(); return refused.has(keyOf(box, record)); },
    orphans: () => [...orphaned.values()],
    // why: words the script already has are no longer the writer's own, and a later Save would put them over newer ones
    letGo: stored => { for (const draft of [...held.values()]) if (stored(draft)) end(draft.box, draft.record); },
    dismiss: end,
    follow: settledId => {
      for (const [key, draft] of [...held]) {
        const record = settledId(draft.record), next = keyOf(draft.box, record);
        if (next === key) continue;
        if (refused.has(key)) refused.add(next);
        const over = typedOver.get(key);
        forget(key);
        const there = held.get(next);
        if (!there) hold({ ...draft, record }, over);
        else if (there.text !== draft.text) orphaned.set(key, plain(draft));
      }
    },
    clear: () => { held.clear(); refused.clear(); orphaned.clear(); typedOver.clear(); }
  };
}

export function typedOrphansHtml(orphans: readonly TypedDraft[], label: (draft: TypedDraft) => string): string {
  if (!orphans.length) return "";
  return '<div class="typed-unsaved" role="group" aria-label="Text that was not saved">' + orphans.map(draft =>
    '<div class="typed-unsaved-item"><span class="typed-unsaved-label">' + escapeHtml(label(draft)) + '</span>' +
      '<textarea class="typed-unsaved-text" readonly rows="2" aria-label="' + escapeHtml(label(draft)) + '">\n' + escapeHtml(draft.text) + '</textarea>' +
      '<button type="button" class="typed-unsaved-dismiss btn-outline is-small" data-action="typed-unsaved-dismiss" data-box="' +
        escapeHtml(draft.box) + '" data-record="' + escapeHtml(draft.record) + '">Dismiss</button></div>').join("") + '</div>';
}
