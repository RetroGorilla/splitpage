import type { Packaging, PackagingPair } from "../../core/document/packaging.ts";
import { DESCRIPTION_MAX } from "../../core/production/publish-kit.ts";
import type { DescriptionLine, PublishKit } from "../../core/production/publish-kit.ts";
import { element, icon, pairLabel } from "./parts.ts";
import type { PackagingPorts } from "./ports.ts";

export interface PublishPreview {
  readonly root: HTMLElement;
  readonly draw: (packaging: Packaging | undefined, kit: PublishKit) => void;
  readonly light: (to: string | null) => void;
  readonly clear: () => void;
  readonly act: (button: HTMLElement) => void;
}

interface Note {
  readonly kind: "bad" | "good" | "";
  readonly icon: string;
  readonly text: string;
  readonly to?: string;
}

type Copied = "description" | "title" | "thumbnail";

function counted(n: number, one: string, many: string): string {
  return n + " " + (n === 1 ? one : many);
}

function notesFor(kit: PublishKit, stale: boolean): Note[] {
  const notes: Note[] = [], bad = kit.chapters.filter(chapter => chapter.problem), over = kit.text.length - DESCRIPTION_MAX;
  if (bad[0]) notes.push({ kind: "bad", icon: "i-alert", to: "chapter-" + bad[0].ref, text: counted(bad.length, "chapter needs", "chapters need") + " fixing, or YouTube may show none of them." });
  else if (kit.tooFew) notes.push({ kind: "bad", icon: "i-alert", to: "chapters", text: "YouTube needs at least 3 chapters to show any." });
  const guess = kit.chapters.find(chapter => chapter.estimated);
  if (guess) notes.push({ kind: "", icon: "i-clock", to: "chapter-" + guess.ref, text: counted(kit.estimates, "chapter time is an estimate.", "chapter times are estimates.") });
  if (over > 0) notes.push({ kind: "bad", icon: "i-alert", text: "The description is " + counted(over, "character", "characters") + " over YouTube’s limit of 5,000." });
  if (stale) notes.push({ kind: "", icon: "i-repeat", text: "You changed the description after copying it." });
  if (!notes.length && kit.opening && kit.chapters.some(chapter => chapter.time !== null)) notes.push({ kind: "good", icon: "i-check-circle", text: "Ready to publish." });
  return notes;
}

export function createPublishPreview(document: Document, ports: Pick<PackagingPorts, "pictures" | "notices" | "clipboard" | "saveThumbnail">): PublishPreview {
  const root = element(document, "aside", "pk-rail pub-rail"), scroll = element(document, "div", "pub-scroll");
  root.setAttribute("aria-label", "What to paste into YouTube");
  const pairHead = element(document, "div", "pk-head"), pairs = element(document, "div", "pk-feed-toggle pub-pairs");
  pairs.setAttribute("role", "group");
  pairs.setAttribute("aria-label", "Kept pair");
  pairHead.append(element(document, "h2", "", "Thumbnail and title"), element(document, "span", "pk-spacer"), pairs);
  const out = element(document, "div", "pub-out"), image = element(document, "img"), title = element(document, "p");
  out.append(image, title);
  const noPair = element(document, "p", "pk-empty", "Keep a pair in Thumbnails & titles and it shows up here.");
  const pairActions = element(document, "div", "pub-out-actions");
  const head = element(document, "div", "pk-head pub-desc-head"), count = element(document, "span", "pk-count");
  count.title = "YouTube allows 5,000 characters";
  head.append(element(document, "h2", "", "Description"), element(document, "span", "pk-spacer"), count);
  const description = element(document, "div", "pub-desc");
  scroll.append(pairHead, out, pairActions, noPair, head, description);
  const foot = element(document, "div", "pub-foot"), notes = element(document, "ul", "pub-notes");
  const buttons = {
    description: copyButton("description", "btn btn-accent"), title: copyButton("title", "sheet-button"), thumbnail: copyButton("thumbnail", "sheet-button")
  };
  pairActions.append(buttons.title, buttons.thumbnail);
  foot.append(notes, buttons.description);
  root.append(scroll, foot);

  let chosen: string | null = null, lit: string | null = null;
  let copied: Partial<Record<Copied, string>> = {};
  let shown: { packaging: Packaging | undefined; kit: PublishKit } | null = null;
  const drawn = new WeakMap<HTMLElement, string>(), asked = new Set<string>();

  function copyButton(what: Copied, className: string): HTMLButtonElement {
    const made = element(document, "button", className);
    made.type = "button";
    made.dataset.act = "copy-" + what;
    return made;
  }

  // why: a press on a button whose element is replaced before the release never becomes a click
  function once(el: HTMLElement, state: unknown, draw: () => void): void {
    const key = JSON.stringify(state);
    if (drawn.get(el) === key) return;
    drawn.set(el, key);
    draw();
  }

  function pairOf(packaging: Packaging | undefined): PackagingPair | undefined {
    const kept = packaging?.pairs ?? [];
    return kept.find(pair => pair.id === chosen) ?? kept.find(pair => pair.ready) ?? kept[0];
  }

  function current() {
    const packaging = shown?.packaging, pair = pairOf(packaging);
    const thumb = packaging?.thumbnails.find(item => item.id === pair?.thumb);
    return { pair, thumb, label: packaging && pair ? pairLabel(packaging, pair.thumb, pair.title) : "", title: packaging?.titles.find(item => item.id === pair?.title)?.text ?? "" };
  }

  function drawPair(packaging: Packaging | undefined): void {
    const kept = packaging?.pairs ?? [], now = current();
    const labels = kept.map(pair => ({ id: pair.id, label: packaging ? pairLabel(packaging, pair.thumb, pair.title) : "", on: pair === now.pair }));
    once(pairs, labels, function () {
      const focused = pairs.contains(document.activeElement);
      pairs.replaceChildren(...labels.map(function ({ id, label, on }) {
        const choice = element(document, "button", "", label);
        choice.type = "button";
        choice.dataset.pair = id;
        choice.setAttribute("aria-pressed", String(on));
        return choice;
      }));
      if (focused) pairs.querySelector<HTMLElement>('[aria-pressed="true"]')?.focus();
    });
    pairs.hidden = kept.length < 2;
    noPair.hidden = !!now.pair;
    out.hidden = pairActions.hidden = !now.pair;
    title.textContent = now.title;
    const sha = now.thumb?.imageRef.sha256, url = sha ? ports.pictures.urlFor(sha) : null;
    image.alt = now.label ? "Thumbnail " + now.label : "";
    if (url) { if (image.getAttribute("src") !== url) image.src = url; } else image.removeAttribute("src");
    image.hidden = !url;
    if (sha && !url && !asked.has(sha)) {
      asked.add(sha);
      ports.pictures.ensureBytes([sha]).then(redraw, function () {});
    }
    label("title", "Copy title", "Title copied", "i-copy", copied.title === now.title);
    label("thumbnail", "Save thumbnail", "Thumbnail saved", "i-image", !!sha && copied.thumbnail === sha);
  }

  function label(what: Copied, text: string, did: string, iconId: string, done: boolean): void {
    once(buttons[what], [text, done], function () { buttons[what].replaceChildren(icon(document, done ? "i-check" : iconId), done ? did : text); });
  }

  function lineOf(line: DescriptionLine): HTMLElement {
    const made = element(document, "button", "pub-line");
    made.type = "button";
    made.dataset.to = line.to;
    made.title = "Edit this line";
    if (line.time) made.append(element(document, "span", "t" + (line.estimated ? " is-est" : ""), (line.estimated ? "~" : "") + line.time), " ");
    made.append(line.text);
    if (line.url) made.append(element(document, "span", "u", line.url));
    return made;
  }

  function drawDescription(kit: PublishKit): void {
    once(description, [kit.opening, kit.openingLines, kit.lines], function () {
      const focused = document.activeElement, at = focused && description.contains(focused) ? (focused as HTMLElement).dataset.to : undefined;
      const more = element(document, "div", "pub-fold", "Shown after “…more”"), parts: HTMLElement[] = [];
      if (!kit.opening) parts.push(element(document, "p", "pub-blank", "Your opening goes here."));
      if (kit.openingLines === 0 && kit.lines.length) parts.push(more);
      kit.lines.forEach(function (line, i) { parts.push(line ? lineOf(line) : i === kit.openingLines ? more : element(document, "div", "pub-gap")); });
      description.replaceChildren(...parts);
      if (at) description.querySelector<HTMLElement>('[data-to="' + at + '"]')?.focus({ preventScroll: true });
      paintLit();
    });
  }

  function drawNotes(list: readonly Note[]): void {
    once(notes, list, function () {
      notes.replaceChildren(...list.map(function (note) {
        const row = element(document, "li", note.kind ? "is-" + note.kind : ""), said = element(document, note.to ? "button" : "span", "", note.text);
        if (note.to) { (said as HTMLButtonElement).type = "button"; said.dataset.to = note.to; }
        row.append(icon(document, note.icon), said);
        return row;
      }));
    });
    notes.hidden = !list.length;
  }

  function draw(packaging: Packaging | undefined, kit: PublishKit): void {
    shown = { packaging, kit };
    drawPair(packaging);
    drawDescription(kit);
    count.textContent = kit.text.length.toLocaleString("en-US") + " / 5,000";
    const stale = copied.description !== undefined && copied.description !== kit.text;
    drawNotes(notesFor(kit, stale));
    label("description", stale ? "Copy the new description" : "Copy description", "Description copied", "i-copy", copied.description === kit.text);
    buttons.description.disabled = !kit.text;
  }

  function redraw(): void {
    if (shown && root.isConnected) draw(shown.packaging, shown.kit);
  }

  function paintLit(): void {
    description.querySelectorAll<HTMLElement>(".pub-line").forEach(function (line) { line.classList.toggle("is-lit", lit !== null && line.dataset.to === lit); });
  }

  function light(to: string | null): void {
    if (lit === to) return;
    lit = to;
    paintLit();
    const line = description.querySelector(".pub-line.is-lit");
    if (!line || scroll.scrollHeight <= scroll.clientHeight) return;
    const box = line.getBoundingClientRect(), view = scroll.getBoundingClientRect();
    if (box.top < view.top + 20 || box.bottom > view.bottom - 20) scroll.scrollTop += box.top - view.top - view.height / 2;
  }

  function copy(what: "description" | "title", text: string, said: string): void {
    const failed = function (): void { ports.notices.show("Could not reach the clipboard.", "warn"); };
    ports.clipboard.copyText(text).then(function (done) {
      if (!done) { failed(); return; }
      copied[what] = text;
      ports.notices.show(said);
      redraw();
    }, failed);
  }

  function act(target: HTMLElement): void {
    if (!shown) return;
    const now = current(), ref = now.thumb?.imageRef;
    if (target.dataset.pair) { chosen = target.dataset.pair; redraw(); return; }
    if (target.dataset.act === "copy-title" && now.title) copy("title", now.title, "Title copied.");
    if (target.dataset.act === "copy-thumbnail" && ref) {
      ports.saveThumbnail(ref, "thumbnail-" + now.label).then(function (saved) {
        if (saved) copied.thumbnail = ref.sha256;
        redraw();
      }, function () { ports.notices.show("Could not save the thumbnail.", "error"); });
    }
    if (target.dataset.act === "copy-description" && shown.kit.text) {
      const n = shown.kit.estimates;
      copy("description", shown.kit.text, n ? "Copied. " + counted(n, "chapter time is still an estimate.", "chapter times are still estimates.") : "Description copied.");
    }
  }

  return { root, draw, light, act, clear: function () { chosen = null; copied = {}; shown = null; asked.clear(); } };
}
