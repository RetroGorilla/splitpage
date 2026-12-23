import type { Format4StandaloneWrites } from "../../adapters/collab/format4/live-session.ts";
import type { openNativeSession } from "../../adapters/collab/native/session.ts";
import type { NativeRecordOutcome } from "../../adapters/collab/native/record-values.ts";
import type { NativeTextRange } from "../../adapters/collab/native/text-commands.ts";
import { ASSIGNEE_MAX } from "../../application/commands/comments.ts";
import type { CommentRecordWriter, ConflictValue } from "../../application/commands/comments.ts";
import { REWRITE_CELL_CHANGED } from "../../application/commands/document-edit.ts";
import type { DocumentSetting } from "../../application/commands/document-settings.ts";
import type { TagRenameOccurrence } from "../../application/commands/tag-rewrites.ts";
import type { RegistryEditor, SharedTagRenameRun, TagCaretMove, TagPlaceRef } from "../../application/commands/registry-editor.ts";
import type { TagChange } from "../../application/commands/production-records.ts";
import type { RecordCommandRun } from "../../application/commands/shared-records.ts";
import { NOTHING_RAN, RECORD_CHANGED, RECORD_REFUSED } from "../../application/commands/shared-records.ts";
import type { ReportPort } from "../../application/session/ports.ts";
import type { SharedDocumentSession } from "../../application/session/shared-session.ts";
import { PATH_MAX, cappedName, cappedText, plainText } from "../../core/document/text-policy.ts";
import { PERSON_NAME_MAX, personNamed } from "../../core/production/records.ts";
import { countPlaces, samePlaces } from "../../core/production/places.ts";
import { isBlankTagName } from "../../core/production/tags.ts";
import { normalizeTagName, registryKey } from "../../core/document/tags.ts";
import { BROLL_PROP_NAME_MAX } from "../../core/document/broll.ts";
import type { NativeRegistryChange } from "../../adapters/collab/native/registry-commands.ts";
import type { DocumentComment, DocumentReply, DocumentRow } from "../../core/document/validated.ts";
import type { RowStatusId } from "../../core/document/timing.ts";
import { cellLength } from "../../core/text/runs.ts";
import { scriptCellOf } from "../richtext.ts";
import { createNativeEditorMedia } from "./native-shared-media.ts";
import { capabilities } from "./ports/capabilities.ts";
import { documentReader } from "./ports/document.ts";
import { notices } from "./ports/effects.ts";
import { text } from "./ports/text.ts";

type NativeRecordsSession = ReturnType<typeof openNativeSession>;
type Admission = Pick<SharedDocumentSession, "admit" | "refuse">;
type ShotLine = NonNullable<Parameters<NativeRecordsSession["commands"]["closeBroll"]>[3]> & { readonly rowId: string };
const STALE_BEAT = "That beat no longer exists.";

function createOccurrenceSettler(native: NativeRecordsSession, occurrence?: TagRenameOccurrence) {
  if (!occurrence || occurrence.field !== "visualText" || occurrence.original === undefined) {
    return { before: undefined, current: () => occurrence };
  }
  const { rowId, field, offset, original } = occurrence;
  let anchor: ReturnType<typeof native.anchorProjectedCaret> = null;
  let unchanged = false;
  const html = () => native.document().rows.find(row => row.id === rowId)?.[field];
  return {
    before: () => {
      unchanged = html() === original;
      if (unchanged && offset !== undefined) anchor = native.anchorProjectedCaret(rowId, true, offset);
    },
    current: (): TagRenameOccurrence | undefined => {
      const nextOriginal = html();
      if (!unchanged || typeof nextOriginal !== "string" || nextOriginal === original) return occurrence;
      const point = anchor && native.resolveTextSelection(anchor)?.head;
      const live = point && native.visualPoint(point.target.beat, point.offset);
      if (offset !== undefined && (!live || live.row !== rowId)) return occurrence;
      return { ...occurrence, original: nextOriginal, ...(live ? { offset: live.offset } : {}) };
    }
  };
}

export function createNativeEditorRecords(
  native: NativeRecordsSession, session: () => Admission | null, actor: string, now: () => number, report: ReportPort,
  settle: () => string | null = () => null, restoreImage?: Format4StandaloneWrites["restoreImage"],
  publishStandalone?: (saveNow: boolean) => void, currentEditor: () => string = () => actor,
  broll?: { readonly pending: (id: string) => ShotLine | undefined; readonly key: (line: ShotLine) => boolean; readonly settle: () => void },
  publishTagged?: () => void
) {
  const selections = new Map<string, readonly NativeTextRange[]>();

  function refuse(reason: string, owner: Admission | null, beat = false): RecordCommandRun {
    if (reason === "full") notices.show("This shared script is full. Export a copy to keep working.", "warn");
    else if (beat && reason === "missing") notices.show(STALE_BEAT, "warn");
    else if (owner) owner.refuse(reason);
    else notices.show("This is not available in a shared session yet.", "warn");
    return RECORD_REFUSED;
  }

  function run(
    permission: "edit" | "comment", write: () => NativeRecordOutcome | { readonly kind: "refused"; readonly reason: string }, done?: () => void,
    beat = false, flush?: () => string | null, saveNow = true
  ): RecordCommandRun {
    const owner = session();
    if (!owner) return refuse("closed", owner);
    try {
      const admission = owner.admit();
      if (admission?.kind === "failed") { report(admission.error); return refuse("failed", owner); }
      if (admission) return admission.notified ? RECORD_REFUSED : refuse(admission.reason, owner);
      const capability = capabilities[permission]();
      if (!capability.allowed) return refuse(capability.reason, owner);
      const pending = flush?.();
      if (pending) return refuse(pending, owner);
      const result = write();
      if (result.kind === "refused") return refuse(result.reason, owner, beat);
      if (result.kind === "unchanged") return NOTHING_RAN;
      publishStandalone?.(saveNow);
      done?.();
      return RECORD_CHANGED;
    } catch (error) {
      report(error);
      return refuse("failed", owner);
    }
  }

  const commands = native.commands;
  const editAttribution = () => ({ by: currentEditor(), at: new Date(now()).toISOString() });
  function conflictCellChanged(id: string): boolean {
    const shown = documentReader.current(), latest = native.document();
    const comment = latest.comments.find(item => item.id === id);
    if (!shown || !comment) return false;
    if (comment.field === "title") return shown.title !== latest.title;
    const field = comment.field === "audioText" || comment.field === "visualText" ? comment.field : null;
    return !!field && shown.rows.find(row => row.id === comment.rowId)?.[field] !== latest.rows.find(row => row.id === comment.rowId)?.[field];
  }

  function writeRegistry(write: () => NativeRecordOutcome | { readonly kind: "refused"; readonly reason: string },
    saveNow = true, shotIds: readonly string[] = [], beforeBrollSettle?: () => void): RecordCommandRun {
    return run("edit", () => {
      if (broll) {
        beforeBrollSettle?.();
        for (const id of shotIds) {
          const line = broll.pending(id);
          if (line && !broll.key(line)) return { kind: "refused", reason: REWRITE_CELL_CHANGED };
        }
        broll.settle();
      }
      return write();
    }, undefined, false, settle, saveNow);
  }

  function sendRegistry(change: NativeRegistryChange): NativeRecordOutcome {
    // why: a note or path is written at every letter, and Undo takes typing back by the word
    const typed = (change.kind === "updateTags" || change.kind === "updatePlaces") && ("notes" in change.fields || "path" in change.fields);
    return typed ? commands.typeTagField(change, now()) : commands.changeRegistry(change);
  }

  function changeRegistry(change: NativeRegistryChange, checked?: () => boolean, saveNow = true): RecordCommandRun {
    return writeRegistry(() => checked && !checked() ? { kind: "refused", reason: "missing" } : sendRegistry(change), saveNow);
  }

  function createRegistry(change: Extract<NativeRegistryChange, { kind: "create" }>, existing?: () => string) {
    let id = "";
    const result = writeRegistry(() => {
      const outcome = commands.changeRegistry(change);
      if ("created" in outcome) id = outcome.created;
      else if (outcome.kind === "unchanged" && existing) id = existing();
      return outcome;
    });
    return { run: result, id };
  }

  function tagCaptured(capture: () => ReturnType<typeof native.captureTagRanges>, cat: string, name: string, caret?: TagCaretMove) {
    let hits = 0;
    const visual = caret?.field === "visualText";
    const caretAt = (offset: number) => caret ? native.anchorProjectedCaret(caret.rowId, visual, offset) : null;
    // why: settling a pending B-roll line can shorten the text before the selected words
    const before = caret ? caretAt(caret.before) : null;
    const result = writeRegistry(() => {
      const receipt = capture();
      if (!receipt) return { kind: "refused", reason: "value" };
      const point = before && visual ? native.resolveTextSelection(before)?.head : null;
      const live = point && native.visualPoint(point.target.beat, point.offset);
      const row = caret && native.document().rows.find(item => item.id === caret.rowId);
      const after = caret && row ? caret.after(scriptCellOf(visual ? row.visualText : row.audioText), live?.offset ?? caret.before) : null;
      const step = before && commands.tagRanges.withSelection(before, receipt, cat, name, editAttribution());
      const outcome = step ? step.result : commands.tagRanges(receipt, cat, name, editAttribution());
      if (outcome.kind === "written") {
        if (step && after !== null) step.recordAfter(caretAt(after));
        hits = outcome.hits;
        publishStandalone?.(true);
        publishTagged?.();
      }
      return outcome;
    });
    return { run: result, hits };
  }

  // why: a shared script repaints a moment after a write, so the place on screen can already have its own item
  function latestPlace({ cat, name, rowId, field, ordinal }: TagPlaceRef): TagPlaceRef | null {
    if (native.isClosingOrClosed()) return null;
    const placesIn = (html: string | null | undefined) => text.productionReaders.tagsInField(html).filter(tag => tag.catId === cat && !tag.cue)
      .map(tag => ({ key: registryKey(cat, tag.name), name: tag.name, text: tag.text }));
    const rows = { before: documentReader.current()?.rows ?? [], now: native.document().rows };
    const countIn = (beats: readonly DocumentRow[]) => countPlaces(beats.flatMap(row => [...placesIn(row.visualText), ...placesIn(row.audioText)].map(({ key }) => key)));
    const latest = placesIn(rows.now.find(row => row.id === rowId)?.[field]);
    const shown = placesIn(rows.before.find(row => row.id === rowId)?.[field]), wanted = registryKey(cat, name);
    const at = shown.flatMap(({ key }, index) => key === wanted ? [index] : [])[ordinal], now = at === undefined ? undefined : latest[at];
    if (!now || !samePlaces(shown, latest, { before: countIn(rows.before), now: countIn(rows.now) })) return null;
    return { cat, name: now.name, rowId, field, ordinal: latest.slice(0, at).filter(({ key }) => key === now.key).length };
  }

  function tagFieldWrite({ owner, notes, path, status }: TagChange) {
    const ownerName = owner && "name" in owner ? cappedText(owner.name, PERSON_NAME_MAX) : undefined;
    if (ownerName === "") return null;
    return {
      fields: { ...(owner && "id" in owner ? { owner: owner.id } : {}),
        ...(notes === undefined ? {} : { notes }), ...(path === undefined ? {} : { path: cappedText(path, PATH_MAX) }),
        ...(typeof status === "string" ? { status } : {}) },
      ...(ownerName === undefined ? {} : { ownerName }), ...(typeof status === "object" ? { cycle: true as const } : {})
    };
  }

  const registry: RegistryEditor = {
    canonicalTagId: id => native.tagGroup(id)?.[0] ?? id,
    shotUnmergedEdits: id => native.shotAlternatives()?.get(id) ?? [],
    showBrollLine: id => {
      const state = native.brollClaimState(id);
      return state === undefined || state === "named";
    },
    addPerson: raw => {
      const name = cappedText(raw, PERSON_NAME_MAX);
      if (!name) return { run: NOTHING_RAN, id: "" };
      return createRegistry({ kind: "create", collection: "people", fields: { name } },
        () => personNamed(native.document(), name)?.id ?? "");
    },
    removePerson: id => changeRegistry({ kind: "remove", collection: "people", ids: [id] }),
    registerTag: (cat, raw) => {
      const name = cappedName(String(raw ?? ""), 80);
      return isBlankTagName(name) ? NOTHING_RAN : changeRegistry({ kind: "create", collection: "tags", fields: { cat, name } });
    },
    updatePlaces: (places, tags, change, saveNow) => {
      const write = tagFieldWrite(change);
      return write ? writeRegistry(() => {
        const latest = places.flatMap(place => latestPlace(place) ?? []);
        return latest.length === places.length
          ? sendRegistry({ kind: "updatePlaces", places: latest, tags: tags.map(({ cat, name }) => ({ cat, name })), ...write })
          : { kind: "refused", reason: "missing" };
      }, saveNow ?? (change.notes === undefined && change.path === undefined)) : NOTHING_RAN;
    },
    untagPlace: shown => writeRegistry(() => {
      const place = latestPlace(shown);
      return place ? commands.changeRegistry({ kind: "untagPlace", place, attribution: editAttribution() }) : { kind: "refused", reason: "missing" };
    }),
    updateTags: (tags, change, saveNow) => {
      const write = tagFieldWrite(change);
      if (!write) return NOTHING_RAN;
      return changeRegistry({ kind: "updateTags", tags: tags.map(({ cat, name }) => ({ cat, name })), ...write }, () => {
        if (native.isClosingOrClosed()) return false;
        const current = new Map(native.document().productionTags.map(tag => [tag?.id, tag]));
        return tags.every(({ id, cat, name }) => {
          if (!id) return true;
          const tag = current.get(registry.canonicalTagId(id));
          return !!tag && registryKey(tag.cat, tag.name) === registryKey(cat, name);
        });
      }, saveNow ?? (change.notes === undefined && change.path === undefined));
    },
    renameTag: (id, name, occurrence) => {
      if (!name) return NOTHING_RAN;
      let detail: Omit<SharedTagRenameRun, keyof RecordCommandRun> = {};
      const settler = createOccurrenceSettler(native, occurrence);
      const run = writeRegistry(() => {
        if (!id) return { kind: "refused", reason: "missing" };
        const current = settler.current();
        const outcome = commands.changeRegistry({ kind: "set", collection: "tags", ids: [id], fields: { name }, attribution: editAttribution(), ...(current ? { occurrence: current } : {}) });
        if ("blocked" in outcome) {
          detail = { blocked: outcome.blocked };
          return { kind: "unchanged" };
        }
        if ("renamed" in outcome) detail = { updated: outcome.renamed.updated, cascade: outcome.renamed.steps };
        return outcome;
      }, true, [], settler.before);
      if (occurrence) publishTagged?.();
      return { ...run, ...detail };
    },
    keepTagOccurrence: ({ cat, name }, occurrence) => {
      const settler = createOccurrenceSettler(native, occurrence);
      const kept = writeRegistry(() => {
        const current = settler.current() ?? occurrence;
        const change = { kind: "occurrence", cat, name, occurrence: current } as const, { rowId, field, offset } = current;
        const caretAt = (at: number) => native.anchorProjectedCaret(rowId, field === "visualText", at);
        const before = offset === undefined || current.edited.length ? null : caretAt(offset + cellLength(current.before));
        if (offset === undefined || !before) return commands.changeRegistry(change);
        const step = commands.changeRegistry.withSelection(before, change);
        if (step.result.kind === "written") step.recordAfter(caretAt(offset));
        return step.result;
      }, true, [], settler.before);
      publishTagged?.();
      return kept;
    },
    removeTags: ids => changeRegistry({ kind: "remove", collection: "tags", ids }),
    tagMentions: ({ cat, name }) => tagCaptured(() => native.captureBulkTags(native.document().rows, name, false), cat, name),
    untaggedMentionCount: name => native.isClosingOrClosed() ? 0 : native.captureBulkTags(native.document().rows, name, false)?.hits ?? 0,
    tagPhraseMentions: (phrase, { cat, name }, caret) => tagCaptured(() => native.captureTagMentions(native.document().rows, phrase), cat, name, caret),
    tagOccurrence: ({ rowId, field, words, cellText, from, to }, { cat, name }) => tagCaptured(() => field === "visualText" || field === "audioText"
      ? native.captureTagOccurrence({ row: rowId, cell: field === "visualText" ? "visual" : "narration", words, text: cellText, from, to })
      : null, cat, name),
    untagMentions: (tags, removed, cuesOnly) => changeRegistry({ kind: "untag", tags: tags.map(({ cat, name }) => ({ cat, name })), ids: removed, ...(cuesOnly && { cuesOnly }), attribution: editAttribution() }),
    gear: raw => {
      const names = new Map<string, string>();
      for (const line of raw.split(/\r\n|\r|\n/)) {
        const name = cappedText(line, 80), key = normalizeTagName(name);
        if (name && !names.has(key)) names.set(key, name);
      }
      return changeRegistry({ kind: "gear", names: [...names.values()] });
    },
    addShot: name => createRegistry({ kind: "create", collection: "shots", fields: { name, origin: "list" } }),
    renameScriptShot: ({ id, rowId, name: previous, markerless, ordinal }, name) => writeRegistry(() => {
      if (!rowId || previous === undefined) return { kind: "refused", reason: REWRITE_CELL_CHANGED };
      const result = commands.changeRegistry({ kind: "renameScriptShot", id, rowId, previous, name,
        ...(markerless && !broll?.pending(id) ? { unkeyed: ordinal } : {}) });
      return result.kind === "refused" && result.reason === "anchor" ? { kind: "refused", reason: REWRITE_CELL_CHANGED } : result;
    }, true, [id]),
    setShots: (ids, fields, owner) => {
      const ownerName = owner && "name" in owner ? cappedText(owner.name, PERSON_NAME_MAX) : undefined;
      if (ownerName === "") return NOTHING_RAN;
      return writeRegistry(() => sendRegistry({ kind: "set", collection: "shots", ids,
        fields: owner && "id" in owner ? { ...fields, owner: owner.id } : fields,
          ...(ownerName === undefined ? {} : { ownerName }) }), true, ids);
    },
    removeShot: id => changeRegistry({ kind: "remove", collection: "shots", ids: [id] }),
    addShotProp: (id, raw) => {
      const prop = cappedText(raw, BROLL_PROP_NAME_MAX);
        return prop ? writeRegistry(() => sendRegistry({ kind: "addProp", id, prop }), true, [id]) : NOTHING_RAN;
    },
    removeShotProp: (id, prop) => changeRegistry({ kind: "removeProp", id, prop })
  };
  const media = createNativeEditorMedia({ native, session, run, refuse });

  return {
    registry,
    mergedTagId: native.mergedTagId,
    packaging: media.packaging,
    beatField: (rowId: string, field: "status" | "lengthSeconds", value: RowStatusId | number | null) => run("edit", () => {
      const target = { kind: "editor-beat" as const, id: rowId, field };
      return value === null ? commands.clearField(target) : commands.setField(target, value);
    }, undefined, true),
    documentSetting: (setting: DocumentSetting) => run("edit", () => commands.setMeta(setting)),
    gallery: media.gallery,
    storePicture: media.storePicture,
    preparePictures: media.preparePictures,
    addPictures: media.addPictures,
    anchor: (id: string, rowId: string, field: "audioText" | "visualText", from: number, to: number, html: string) => run("comment", () => {
      if (native.isClosingOrClosed()) return { kind: "refused", reason: "closed" };
      if (native.document().rows.find(row => row.id === rowId)?.[field] !== html) return { kind: "refused", reason: "anchor" };
      const ranges = native.captureCommentRanges(rowId, field === "visualText", from, to);
      if (!ranges) return { kind: "refused", reason: "anchor" };
      selections.clear();
      selections.set(id, ranges);
      return { kind: "written" };
    }).changed,
    comments: {
      standalone: !!publishStandalone,
      add: (comment: DocumentComment) => {
        let anchorGone = false;
        const wrote = run("comment", () => {
          const { id, rowId, field, body, quotedText, createdAt } = comment;
          const range = selections.get(id);
          if ((field !== "audioText" && field !== "visualText") || !rowId || (!range && !publishStandalone)) return { kind: "refused", reason: "anchor" };
          const result = commands.createComment({ field, rowId, anchorId: id, quotedText: plainText(quotedText),
            author: publishStandalone ? String(comment.author) : currentEditor(), body: String(body), createdAt: String(createdAt), ...(range && { range }) });
          if (result.kind === "written") selections.delete(id);
          if (result.kind === "refused" && result.reason === "anchor-gone") {
            anchorGone = true;
            return { kind: "unchanged" };
          }
          return result;
        });
        return anchorGone ? { ...RECORD_REFUSED, anchorGone: true as const } : wrote;
      },
      cancel: (id: string) => { selections.delete(id); },
      reply: (id: string, reply: DocumentReply) => run("comment", () =>
        commands.createReply(id, { author: publishStandalone ? String(reply.author) : currentEditor(), body: String(reply.body), createdAt: String(reply.createdAt) })),
      restoresImages: !!restoreImage,
      get author() { return currentEditor(); },
      body: (id: string, reply: string | undefined, html: string) => run("edit", () =>
        commands.setCommentBody(reply === undefined ? { comment: id } : { comment: id, reply }, html)),
      resolve: (id: string, resolved: boolean) => run("edit", () => resolved
        ? commands.resolveComment({ comment: id }, editAttribution())
        : commands.reopenComment({ comment: id })),
      assign: (id: string, name: string | null) => run("edit", () => commands.setCommentAssignee(id, cappedText(name ?? "", ASSIGNEE_MAX))),
      restore: (id: string, value: ConflictValue, done: string) => run("edit", () => {
        if (native.isClosingOrClosed()) return { kind: "refused", reason: "closed" };
        if (value.kind === "image" && !restoreImage) return { kind: "refused", reason: "value" };
        if (conflictCellChanged(id)) return { kind: "refused", reason: REWRITE_CELL_CHANGED };
        const pending = settle();
        if (pending) return { kind: "refused", reason: pending };
        if (value.kind === "image") return restoreImage?.(id, value.imageRef, editAttribution()) ?? { kind: "refused", reason: "value" };
        if (value.kind === "title") return commands.restoreConflict(id, value, editAttribution());
        return commands.restoreConflict(id, { kind: "text", runs: scriptCellOf(value.html) }, editAttribution());
      }, () => { notices.show(done, "ok"); }, true),
      remove: (id: string) => run("edit", () => commands.removeComment({ comment: id }))
    } satisfies CommentRecordWriter
  };
}

export type NativeEditorRecords = ReturnType<typeof createNativeEditorRecords>;
