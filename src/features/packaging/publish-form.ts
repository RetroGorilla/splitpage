import { PUBLISH_NAME_MAX, PUBLISH_TEXT_MAX, PUBLISH_URL_MAX } from "../../core/document/publish.ts";
import type { KitChapter, KitCredit, KitLink, PublishKit } from "../../core/production/publish-kit.ts";
import type { PublishSources } from "../../core/production/publish-sources.ts";
import { formatDuration } from "../../core/production/timing.ts";
import { showStored } from "../common/open-boxes.ts";
import type { TextBox } from "../common/open-boxes.ts";
import { element, icon, iconButton, keepFieldFocus, reconcile } from "./parts.ts";

export interface PublishForm {
  readonly root: HTMLElement;
  readonly opening: HTMLTextAreaElement;
  readonly ending: HTMLTextAreaElement;
  readonly length: HTMLInputElement;
  readonly marks: HTMLTextAreaElement;
  readonly lineBoxes: () => Iterable<HTMLInputElement>;
  readonly draw: (stored: PublishKit, sources: PublishSources, pasting: boolean) => void;
  readonly follow: (live: PublishKit, usual: boolean) => void;
  readonly sayMarks: (said: string, ready: boolean) => void;
}

type Listed<T> = T & { readonly id: string };

function words(el: Element | null, text: string): void {
  if (el && el.textContent !== text) el.textContent = text;
}

function button(document: Document, act: string, label: string, iconId = "", className = "btn"): HTMLButtonElement {
  const made = element(document, "button", className);
  made.type = "button";
  made.dataset.act = act;
  if (iconId) made.append(icon(document, iconId));
  made.append(label);
  return made;
}

function field(document: Document, input: string, className: string, label: string, max: number): HTMLInputElement {
  const box = element(document, "input", className);
  box.type = "text";
  box.maxLength = max;
  box.spellcheck = false;
  box.autocomplete = "off";
  box.dataset.input = input;
  box.setAttribute("aria-label", label);
  return box;
}

function timeField(document: Document, input: string, label: string): HTMLInputElement {
  const box = field(document, input, "pub-time", label, 12);
  box.placeholder = " ";
  box.title = "Clear it to go back to the estimate";
  return box;
}

function checkbox(document: Document): HTMLInputElement {
  const box = element(document, "input", "pub-check");
  box.type = "checkbox";
  box.dataset.input = "on";
  return box;
}

function section(document: Document, id: string, title: string) {
  const root = element(document, "section", "pub-section"), head = element(document, "div", "pk-head");
  const count = element(document, "span", "pk-count"), hint = element(document, "p", "pk-hint");
  root.dataset.sec = id;
  head.append(element(document, "h2", "", title), count, element(document, "span", "pk-spacer"));
  root.append(head, hint);
  return { root, head, count, hint };
}

function textArea(document: Document, id: string, label: string, placeholder: string): HTMLTextAreaElement {
  const box = element(document, "textarea", "pub-text");
  box.dataset.input = id;
  box.maxLength = PUBLISH_TEXT_MAX;
  box.placeholder = placeholder;
  box.setAttribute("aria-label", label);
  return box;
}

function showTime(box: HTMLInputElement, at: number | null): void {
  const held = box.defaultValue;
  showStored(box, at === null ? "" : formatDuration(at));
  if (held !== box.defaultValue) box.removeAttribute("aria-invalid");
}

function makeRow(document: Document, kind: "chapter" | "link" | "credit", item: { readonly id: string; readonly own: boolean }): HTMLElement {
  const row = element(document, "li", "pub-row is-" + kind), source = element(document, "span", "pub-src");
  row.dataset.id = item.id;
  if (item.own) row.dataset.own = "true";
  if (item.own) source.append(iconButton(document, "remove", "i-trash", "Remove this " + kind, "pk-icon-btn is-danger"));
  const name = field(document, "name", "pub-field", kind === "chapter" ? "Chapter name" : kind === "link" ? "Link name" : "Name", PUBLISH_NAME_MAX);
  name.placeholder = kind === "chapter" ? "Chapter name" : kind === "link" ? "Name viewers see" : "Name";
  if (kind === "chapter") {
    const warn = element(document, "div", "pub-warn"), join = button(document, "join", "Join it to the one above", "", "");
    warn.append(icon(document, "i-alert"), element(document, "span"), join);
    row.append(item.own ? element(document, "span") : checkbox(document), element(document, "span", "pub-time-fixed", "0:00"),
      timeField(document, "at", "Start time"), name, element(document, "span", "pub-joined"), source, warn);
    return row;
  }
  const note = element(document, "div", "pub-warn is-note");
  note.append(icon(document, kind === "link" ? "i-alert" : "i-info"), element(document, "span"));
  if (kind === "link") {
    const url = item.own ? field(document, "url", "pub-field", "Web address", PUBLISH_URL_MAX) : element(document, "span", "pub-url");
    if (item.own) (url as HTMLInputElement).placeholder = "https://";
    row.append(checkbox(document), name, url, source, note);
  } else {
    const role = field(document, "role", "pub-field is-role", "Role", PUBLISH_NAME_MAX);
    role.placeholder = "Role";
    row.append(checkbox(document), role, name, source, note);
  }
  return row;
}

const input = (row: Element, name: string) => row.querySelector<HTMLInputElement>('[data-input="' + name + '"]');

function show(el: HTMLElement | null, on: boolean): void {
  if (el) el.hidden = !on;
}

function drawRow(row: HTMLElement, item: { readonly name: string; readonly from?: string; readonly own: boolean }): void {
  const name = input(row, "name"), source = row.querySelector<HTMLElement>(".pub-src");
  if (name) showStored(name, item.name);
  if (item.own || item.from === undefined) return;
  words(source, item.from);
  source?.setAttribute("title", item.from);
}

function drawChapter(row: HTMLElement, chapter: KitChapter): void {
  const from = "Scene " + chapter.letter + (chapter.scene && chapter.scene !== chapter.name ? " · " + chapter.scene : "");
  drawRow(row, { name: chapter.name, own: chapter.own, from });
  const time = input(row, "at");
  if (time) showTime(time, chapter.at);
}

function followChapter(row: HTMLElement, chapter: KitChapter): void {
  const named = chapter.name || (chapter.letter ? "Scene " + chapter.letter : "this chapter");
  const check = input(row, "on"), time = input(row, "at");
  row.classList.toggle("is-off", !chapter.on);
  if (check) { check.checked = chapter.on; check.setAttribute("aria-label", chapter.on ? "“" + named + "” is a chapter" : "Make “" + named + "” a chapter"); }
  show(row.querySelector(".pub-time-fixed"), chapter.fixed);
  show(time, chapter.on && !chapter.fixed);
  show(input(row, "name"), chapter.on);
  show(row.querySelector(".pub-src"), chapter.on);
  if (time) {
    time.setAttribute("aria-label", "Start time of " + named);
    time.placeholder = chapter.estimated ? "~" + formatDuration(chapter.time as number) : chapter.own ? "0:00" : " ";
  }
  const joined = row.querySelector<HTMLElement>(".pub-joined");
  show(joined, !chapter.on);
  if (!chapter.on) words(joined, named + (chapter.joins === null ? ", not in the chapter list" : ", part of “" + chapter.joins + "”"));
  const warn = row.querySelector<HTMLElement>(".pub-warn");
  show(warn, !!chapter.problem);
  words(warn?.querySelector("span") ?? null, chapter.problem?.text ?? "");
  show(row.querySelector('[data-act="join"]'), chapter.problem?.kind === "short" && !chapter.own && !chapter.fixed);
}

function followPick(row: HTMLElement, item: KitLink | KitCredit, label: string, note: string): void {
  const check = input(row, "on"), warn = row.querySelector<HTMLElement>(".pub-warn");
  row.classList.toggle("is-off", !item.on);
  if (check) { check.checked = item.on; check.setAttribute("aria-label", label); }
  show(warn, !!note);
  words(warn?.querySelector("span") ?? null, note);
}

function drawLink(row: HTMLElement, link: KitLink): void {
  drawRow(row, link);
  const url = input(row, "url"), shown = row.querySelector(".pub-url");
  if (url) showStored(url, link.url);
  words(shown, link.url.replace(/^https?:\/\/(www\.)?/i, ""));
  shown?.setAttribute("title", link.url);
}

function drawCredit(row: HTMLElement, credit: KitCredit): void {
  drawRow(row, credit);
  const role = input(row, "role"), name = input(row, "name");
  if (role) showStored(role, credit.role);
  if (name && credit.ref.startsWith("sound")) name.placeholder = "Track and artist";
}

function chaptersSection(document: Document) {
  const made = section(document, "chapters", "Chapters");
  const length = timeField(document, "length", "Final length of the video"), lengthLabel = element(document, "label", "pub-length", "Final length");
  lengthLabel.append(length);
  const paste = button(document, "paste", "Paste times", "i-clipboard");
  made.head.append(lengthLabel, paste);
  const panel = element(document, "div", "pub-paste"), marks = element(document, "textarea", "pub-text"), marksLabel = element(document, "label", "", "Paste the markers from your edit, one per line. They fill the chapters from top to bottom.");
  marks.spellcheck = false;
  marks.placeholder = "00:00:23:00  Meet the camera\n00:01:03:12  Light seals\n…";
  marksLabel.append(marks);
  const foot = element(document, "div", "pub-paste-foot"), said = element(document, "p"), fill = button(document, "fill", "Fill in the times", "", "btn btn-accent");
  said.setAttribute("role", "status");
  foot.append(said, button(document, "paste-cancel", "Cancel"), fill);
  panel.append(marksLabel, foot);
  return { ...made, length, lengthLabel, paste, panel, marks, said, fill };
}

export function createPublishForm(document: Document): PublishForm {
  const root = element(document, "div", "pk-board pub-board");
  const openingPart = section(document, "opening", "Opening"), opening = textArea(document, "opening", "Opening", "Say what the video is about");
  openingPart.hint.textContent = "Viewers see the first two lines or so before they click “…\u2060more”.";
  const first = button(document, "first-beat", "Start from the first beat");
  openingPart.head.append(first);
  openingPart.root.append(opening);

  const chapters = chaptersSection(document), links = section(document, "links", "Links"), credits = section(document, "credits", "Credits");
  const [chapterList, linkList, creditList] = ([[chapters, "chapter"], [links, "link"], [credits, "credit"]] as const).map(function ([part, kind]) {
    const list = element(document, "ul", "pub-list"), under = element(document, "div", "pub-under");
    under.append(button(document, "add-" + kind, "Add a " + kind, "i-plus"));
    if (kind === "chapter") part.root.append(chapters.panel);
    part.root.append(list, under);
    return list;
  }) as unknown as readonly [HTMLElement, HTMLElement, HTMLElement];

  const endingPart = section(document, "ending", "Ending"), ending = textArea(document, "ending", "Ending", "The lines you put under every video");
  endingPart.hint.textContent = "Your usual sign-off, social links or sponsor wording.";
  const usual = element(document, "button", "pk-switch"), track = element(document, "span", "pk-switch-track");
  usual.type = "button";
  usual.dataset.act = "usual";
  usual.setAttribute("role", "switch");
  track.append(element(document, "span", "pk-switch-thumb"));
  usual.append(track, "Use on new scripts");
  endingPart.head.append(usual);
  endingPart.root.append(ending);
  root.append(openingPart.root, chapters.root, links.root, credits.root, endingPart.root);

  const rows = <T extends { readonly ref: string }>(kind: string, list: readonly T[]): Listed<T>[] => list.map(item => ({ ...item, id: kind + "-" + item.ref }));
  const rowOf = (id: string) => root.querySelector<HTMLElement>('[data-id="' + id + '"]');
  let firstWords = "";

  function draw(stored: PublishKit, sources: PublishSources, pasting: boolean): void {
    firstWords = sources.firstWords;
    showStored(opening, stored.opening);
    showStored(ending, stored.ending);
    showTime(chapters.length, stored.length);
    keepFieldFocus(root, function () {
      reconcile(chapterList, rows("chapter", stored.chapters), item => makeRow(document, "chapter", item), drawChapter);
      reconcile(linkList, rows("link", stored.links), item => makeRow(document, "link", item), drawLink);
      reconcile(creditList, rows("credit", stored.credits), item => makeRow(document, "credit", item), drawCredit);
    });
    const some = stored.chapters.length > 0, scenes = sources.scenes.length > 1;
    show(chapters.lengthLabel, some);
    show(chapters.paste, scenes);
    show(chapters.panel, scenes && pasting);
    chapters.paste.setAttribute("aria-expanded", String(pasting));
    words(chapters.hint, !some ? "Name your scenes in Split and each one becomes a chapter here. You can also add chapters yourself."
      : sources.total > 0 && sources.scenes.length ? "Times marked ~ are estimates. Type the real ones from your edit and the rest adjust to match." : "Type when each chapter starts in your finished video.");
    words(links.hint, stored.links.length ? "Every web link in your script, comments and Production. Only the ones you tick are published."
      : "Web links you put in the script, comments or Production show up here to pick from.");
    words(credits.hint, stored.credits.length ? "From Cast, People and your music. Only the ones you tick are published."
      : "People and music you add in Production and Post show up here to pick from.");
    [chapterList, linkList, creditList].forEach(function (list) { list.hidden = !list.firstChild; });
  }

  function follow(live: PublishKit, usualOn: boolean): void {
    const count = (list: readonly { readonly on: boolean }[]) => String(list.filter(item => item.on).length || "");
    words(chapters.count, count(live.chapters));
    words(links.count, count(live.links));
    words(credits.count, count(live.credits));
    live.chapters.forEach(function (chapter) { const row = rowOf("chapter-" + chapter.ref); if (row) followChapter(row, chapter); });
    live.links.forEach(function (link) {
      const row = rowOf("link-" + link.ref);
      if (row) followPick(row, link, "Include " + (link.name || link.url || "this link"), link.shared ? "This looks like a shared file link. Anyone watching could open it." : "");
    });
    live.credits.forEach(function (credit) {
      const row = rowOf("credit-" + credit.ref);
      if (row) followPick(row, credit, "Credit " + (credit.name || credit.role || "this person"), credit.hint);
    });
    chapters.length.placeholder = live.end > 0 ? "~" + formatDuration(live.end) : "0:00";
    show(first, !opening.value.trim() && !!firstWords);
    usual.disabled = !live.ending;
    usual.setAttribute("aria-checked", String(usualOn));
  }

  return {
    root, opening, ending, length: chapters.length, marks: chapters.marks, draw, follow,
    lineBoxes: () => root.querySelectorAll<HTMLInputElement>("input.pub-field, input.pub-time"),
    sayMarks: function (said, ready) { words(chapters.said, said); chapters.fill.disabled = !ready; }
  };
}

export function rowInput(box: TextBox | Element): { readonly id: string; readonly own: boolean; readonly input: string } | null {
  const row = box.closest<HTMLElement>(".pub-row"), name = (box as HTMLElement).dataset.input;
  return row?.dataset.id && name ? { id: row.dataset.id, own: row.dataset.own === "true", input: name } : null;
}
