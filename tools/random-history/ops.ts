// why: one random edit generator for the solo and shared history testers, so both play the same steps

export function random(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export const AT = "2026-11-19T01:02:03.000Z";

export interface Ctx {
  next: number;
  readonly typed: string[];
}

export function mark(ctx: Ctx): string {
  const letter = String.fromCharCode(0x4e00 + ctx.next++);
  ctx.typed.push(letter);
  return letter;
}

export function plain(html: unknown): string {
  return String(html ?? "").replace(/<br\s*\/?>/g, "\n").replace(/<[^>]*>/g, "").replace(/&nbsp;/g, " ").replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, "\"");
}

export const picture = (digit: number) => ({ sha256: String(digit).repeat(64).slice(0, 64), width: 10, height: 20, mime: "image/png" as const });

type Any = any;

export const EDIT_KINDS = [
  "type", "type", "type", "type", "typeVisual", "typeVisual", "delete", "delete", "split", "split", "join", "insert",
  "remove", "move", "archive", "unarchive", "heading", "renameHeading", "removeHeading", "restoreHeading", "bold",
  "tag", "tagNew", "tagSet", "tagRemove", "comment", "comment", "reply", "resolve", "removeComment", "broll", "brollSet",
  "gallery", "gallery", "note", "status", "length", "packaging", "packaging", "person", "title", "meta", "undo", "undo", "redo"
] as const;

export type EditKind = typeof EDIT_KINDS[number] | string;

export function edit(session: Any, kind: EditKind, rand: () => number, ctx: Ctx, gallery?: (digit: number) => Any): string | null {
  const pick = <T>(list: readonly T[]): T | undefined => list[Math.floor(rand() * list.length)];
  const c = session.commands;
  const doc = session.document();
  const rows: Any[] = doc.rows;
  const row = pick(rows);
  const anchor = (beat: string, cell: string, from: number, to = from) => {
    const result = c.anchorText({ beat, cell }, from, to);
    return result.kind === "anchored" ? result.range : null;
  };
  const span = (beat: string, cell: "narration" | "visual", empty: boolean) => {
    const found = rows.find(r => r.id === beat);
    const length = plain(cell === "narration" ? found?.audioText : found?.visualText).length;
    const from = Math.floor(rand() * (length + 1));
    const to = empty ? from : Math.min(length, from + 1 + Math.floor(rand() * 4));
    return { from, to, length };
  };
  const done = (result: Any, text: string) => result && result.kind === "written" ? text : null;
  const stamp = { by: "Writer", at: AT };
  const beat = row?.id as string;
  const headings: Any[] = doc.sections ?? [];
  switch (kind) {
    case "type": case "typeVisual": {
      if (!row) return done(c.createFirstBeat(mark(ctx), stamp), "first beat");
      const cell = kind === "type" ? "narration" : "visual";
      const at = span(beat, cell, true);
      const range = anchor(beat, cell, at.from);
      if (!range) return null;
      const text = mark(ctx) + (rand() < 0.5 ? " " : "");
      return done(c.typeText(range, text, rand() < 0.1 ? { i: true } : {}, stamp), `type ${text} in ${cell} of ${beat} at ${at.from}`);
    }
    case "delete": {
      if (!row) return null;
      const cell = rand() < 0.7 ? "narration" : "visual";
      const at = span(beat, cell, false);
      if (at.to <= at.from) return null;
      const range = anchor(beat, cell, at.from, at.to);
      return range && done(c.deleteText(range, stamp), `delete ${at.from}-${at.to} of ${cell} of ${beat}`);
    }
    case "split": {
      if (!row) return null;
      const at = span(beat, "narration", true);
      const range = anchor(beat, "narration", at.from);
      return range && done(c.splitRow(range), `split ${beat} at ${at.from}`);
    }
    case "join": {
      const index = rows.indexOf(row);
      if (index < 1) return null;
      return done(c.joinRow(beat, rows[index - 1].id, " "), `join ${beat} into ${rows[index - 1].id}`);
    }
    case "insert":
      if (!row) return null;
      return done(c.insertAdjacentBeat(beat, rand() < 0.5 ? "above" : "below", stamp, undefined, mark(ctx)), `insert beside ${beat}`);
    case "remove":
      if (!row) return null;
      return done(c.removeRows([beat]), `remove beat ${beat}`);
    case "move": {
      const target = pick(rows);
      if (!row || !target || target.id === beat) return null;
      return done(c.moveBlocks([{ kind: "beat", id: beat }], rand() < 0.15 ? null : { kind: "beat", id: target.id }), `move ${beat} before ${target.id}`);
    }
    case "archive":
      if (!row) return null;
      return done(c.setField({ kind: "editor-beat", id: beat, field: "beatArchived" }, true), `archive ${beat}`);
    case "unarchive": {
      const found = pick<Any>((doc.archivedBeats as Any[]) ?? []);
      if (!found) return null;
      return done(c.clearField({ kind: "editor-beat", id: found.id, field: "beatArchived" }), `unarchive ${found.id}`);
    }
    case "heading": {
      if (!row) return null;
      const range = anchor(beat, "narration", 0);
      const id = "H" + ctx.next;
      return range && done(c.createHeading(range, id, "Scene " + mark(ctx)), `heading ${id} at ${beat}`);
    }
    case "renameHeading": {
      const head = pick(headings);
      if (!head) return null;
      const length = String(head.name).length;
      const range = c.anchorText({ beat: head.id, cell: "name" }, 0, length);
      return range.kind === "anchored" ? done(c.renameHeading(range.range, "Renamed " + mark(ctx)), `rename heading ${head.id}`) : null;
    }
    case "removeHeading": {
      const head = pick(headings);
      if (!head) return null;
      return done(c.removeHeading(head.id), `remove heading ${head.id}`);
    }
    case "restoreHeading": {
      const id = pick<string>([...session.ydoc.getMap("headings").keys()] as string[]);
      if (!id) return null;
      return done(c.restoreHeading(id), `restore heading ${id}`);
    }
    case "bold": {
      if (!row) return null;
      const at = span(beat, "narration", false);
      if (at.to <= at.from) return null;
      const range = anchor(beat, "narration", at.from, at.to);
      return range && done(c.formatText(range, { kind: "plain", mark: pick(["b", "i", "u"]), on: rand() < 0.7 }), `format ${beat} ${at.from}-${at.to}`);
    }
    case "tag": {
      if (!row) return null;
      const at = span(beat, "narration", false);
      if (at.to <= at.from) return null;
      const range = anchor(beat, "narration", at.from, at.to);
      const id = "t:prop:" + pick(["lamp", "card", "drone"]);
      return range && done(c.formatText(range, { kind: "tag", id, on: rand() < 0.75 }), `tag ${id} on ${beat} ${at.from}-${at.to}`);
    }
    case "tagNew":
      return done(c.changeRegistry({ kind: "create", collection: "tags", fields: { name: pick(["Lamp", "Card", "Drone", "Mug"]) + (rand() < 0.5 ? "" : mark(ctx)), cat: pick(["prop", "location", "gear"]) } }), "new tag record");
    case "tagSet": {
      const tag = pick<Any>(doc.productionTags as Any[]);
      if (!tag?.id) return null;
      return done(c.changeRegistry({ kind: "set", collection: "tags", ids: [tag.id], fields: { notes: "note " + mark(ctx) } }), `tag notes ${tag.id}`);
    }
    case "tagRemove": {
      const tag = pick<Any>(doc.productionTags as Any[]);
      if (!tag?.id) return null;
      return done(c.changeRegistry({ kind: "remove", collection: "tags", ids: [tag.id] }), `remove tag record ${tag.id}`);
    }
    case "person":
      return done(c.changeRegistry({ kind: "create", collection: "people", fields: { name: "Crew " + mark(ctx) } }), "new person");
    case "comment": {
      if (!row) return null;
      const at = span(beat, "narration", false);
      if (at.to <= at.from) return null;
      const range = anchor(beat, "narration", at.from, at.to);
      if (!range) return null;
      const id = "c" + ctx.next;
      const quoted = plain(row.audioText).slice(at.from, at.to);
      return done(c.createComment({ id, author: "Writer", body: "body " + mark(ctx), createdAt: AT, field: "audioText", rowId: beat, anchorId: id, quotedText: quoted, range }), `comment on ${beat} ${at.from}-${at.to}`);
    }
    case "reply": {
      const comment = pick<Any>(doc.comments as Any[]);
      if (!comment) return null;
      return done(c.createReply(comment.id, { id: "r" + ctx.next, author: "Writer", body: "reply " + mark(ctx), createdAt: AT }), `reply ${comment.id}`);
    }
    case "resolve": {
      const comment = pick<Any>(doc.comments as Any[]);
      if (!comment) return null;
      return done(comment.resolved ? c.reopenComment({ comment: comment.id }) : c.resolveComment({ comment: comment.id }, { by: "Writer", at: AT }), `resolve ${comment.id}`);
    }
    case "removeComment": {
      const comment = pick<Any>(doc.comments as Any[]);
      if (!comment) return null;
      return done(c.removeComment({ comment: comment.id }), `remove comment ${comment.id}`);
    }
    case "broll": {
      if (!row) return null;
      const length = plain(row.visualText).length;
      const range = anchor(beat, "visual", length);
      if (!range) return null;
      const written = c.typeText(range, (length ? "\n" : "") + "B-roll: desk " + mark(ctx), {}, stamp);
      if (written.kind !== "written") return null;
      c.closeBroll(beat);
      return `b-roll on ${beat}`;
    }
    case "brollSet": {
      const shot = pick<Any>(doc.brollShots as Any[]);
      if (!shot) return null;
      const choice = Math.floor(rand() * 3);
      if (choice === 0) return done(c.changeRegistry({ kind: "set", collection: "shots", ids: [shot.id], fields: { notes: "shot " + mark(ctx) } }), `shot notes ${shot.id}`);
      if (choice === 1) return done(c.changeRegistry({ kind: "addProp", id: shot.id, prop: pick(["Lamp", "Mug", "Card"]) }), `shot prop ${shot.id}`);
      return done(c.changeRegistry({ kind: "set", collection: "shots", ids: [shot.id], fields: { status: pick(["shot", "todo"]) } }), `shot status ${shot.id}`);
    }
    case "gallery": {
      if (!row) return null;
      const digit = 1 + Math.floor(rand() * 9);
      const image = gallery ? gallery(digit) : picture(digit);
      const choice = rand();
      const value = choice < 0.6 ? { imageRef: image, imageName: "pic " + mark(ctx) }
        : choice < 0.8 ? { moreImages: [{ imageRef: image, name: "more " + mark(ctx) }] }
          : { imageRef: null };
      return done(c.setField({ kind: "gallery", id: beat }, value), `gallery ${beat} ${JSON.stringify(Object.keys(value))} ${digit}`);
    }
    case "note":
      if (!row) return null;
      return done(c.setField({ kind: "beat", id: beat, field: pick(["postNotes", "brollNotes", "visualNotes"]) }, "note " + mark(ctx)), `note on ${beat}`);
    case "status":
      if (!row) return null;
      return done(c.setField({ kind: "beat", id: beat, field: "status" }, pick(["todo", "ready", "shot"])), `status ${beat}`);
    case "length":
      if (!row) return null;
      return done(c.setField({ kind: "beat", id: beat, field: "lengthSeconds" }, 5 + Math.floor(rand() * 20)), `length ${beat}`);
    case "packaging": {
      const pack: Any = doc.packaging ?? {};
      const title = pick<Any>(pack.titles ?? []), thumb = pick<Any>(pack.thumbnails ?? []);
      const choice = Math.floor(rand() * 6);
      if (choice === 0 || !title) return done(c.changePackaging({ kind: "addTitle", text: "Title " + mark(ctx) }), "add title");
      if (choice === 1) return done(c.changePackaging({ kind: "editTitle", id: title.id, text: "Edited " + mark(ctx) }), `edit title ${title.id}`);
      if (choice === 2) return done(c.changePackaging({ kind: "removeTitle", id: title.id }), `remove title ${title.id}`);
      if (choice === 3 || !thumb) {
        const digit = 1 + Math.floor(rand() * 9);
        return done(c.changePackaging({ kind: "addThumbnail", imageRef: gallery ? gallery(digit) : picture(digit), name: "thumb " + mark(ctx) }), "add thumbnail");
      }
      if (choice === 4) return done(c.changePackaging({ kind: "thumbnailNote", id: thumb.id, note: "tn " + mark(ctx) }), `thumb note ${thumb.id}`);
      return done(c.changePackaging({ kind: "addPair", thumb: thumb.id, title: title.id }), "add pair");
    }
    case "title": {
      const range = c.anchorText({ beat: "", cell: "title" }, 0, String(doc.title).length);
      return range.kind === "anchored" ? done(c.replaceTitle(range.range, "Script " + mark(ctx)), "title") : null;
    }
    case "meta": {
      const meta = session.commands.setMeta;
      if (!meta) return null;
      return done(meta({ field: rand() < 0.5 ? "targetSeconds" : "wordsPerMinute", value: 100 + Math.floor(rand() * 60) }), "meta");
    }
    case "undo": return done(c.undo(), "undo");
    case "redo": return done(c.redo(), "redo");
  }
  return null;
}

export function deepDiff(a: unknown, b: unknown, path = "$", out: string[] = []): string[] {
  if (out.length > 6) return out;
  if (Object.is(a, b)) return out;
  if (typeof a !== "object" || typeof b !== "object" || a === null || b === null || Array.isArray(a) !== Array.isArray(b)) {
    out.push(`${path}: ${JSON.stringify(a)?.slice(0, 160)} != ${JSON.stringify(b)?.slice(0, 160)}`);
    return out;
  }
  const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
  for (const key of keys) deepDiff((a as Any)[key], (b as Any)[key], path + "." + key, out);
  return out;
}

export const SCRIPT_ROWS = [
  { id: "A", audioText: "alpha bravo", visualText: "Wide shot" },
  { id: "B", audioText: "charlie", visualText: "" },
  { id: "C", audioText: "delta echo foxtrot", visualText: "Close" }
];
