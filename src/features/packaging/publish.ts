import type { OpenBoxGroup } from "../../application/editing/open-boxes.ts";
import type { Packaging } from "../../core/document/packaging.ts";
import { PUBLISH_SECONDS_MAX, PUBLISH_TEXT_MAX, normalizePublish, ownPublishRef, publishKey, publishValue } from "../../core/document/publish.ts";
import type { PublishFields, PublishPatch, PublishRowField, PublishRowKind, PublishValue } from "../../core/document/publish.ts";
import { markerPatch, publishKit, readMarkerTimes, readPublishTime, rowPatch } from "../../core/production/publish-kit.ts";
import type { PublishKit } from "../../core/production/publish-kit.ts";
import type { PublishSources } from "../../core/production/publish-sources.ts";
import { formatDuration } from "../../core/production/timing.ts";
import { boxName, openBoxGroup, touched } from "../common/open-boxes.ts";
import { noteToSave, replacing } from "../common/same-box.ts";
import { createLostWords } from "./lost-words.ts";
import { createPublishForm, rowInput } from "./publish-form.ts";
import { createPublishPreview } from "./publish-preview.ts";
import { element } from "./parts.ts";
import type { PackagingContext } from "./parts.ts";

export interface PackagingPublish {
  readonly root: HTMLElement;
  readonly boxes: OpenBoxGroup;
  readonly render: () => void;
  readonly refresh: () => void;
  readonly clear: () => void;
  readonly dispose: () => void;
}

const NO_SOURCES: PublishSources = { scenes: [], total: 0, links: [], credits: [], firstWords: "" };
const BARE_ADDRESS = /^[\w-]+(\.[\w-]+)+([/?#:]|$)/;

type RowPlace = { readonly kind: PublishRowKind; readonly ref: string; readonly own: boolean; readonly field: PublishRowField };

function placeOf(box: Element): RowPlace | null {
  const at = rowInput(box), match = at && /^(chapter|link|credit)-(.+)$/.exec(at.id);
  return at && match ? { kind: match[1] as PublishRowKind, ref: match[2] as string, own: at.own, field: at.input as PublishRowField } : null;
}

function isTime(box: HTMLInputElement): boolean {
  return box.classList.contains("pub-time");
}

function markerWords(kit: PublishKit, text: string): { readonly said: string; readonly patch: PublishPatch; readonly count: number } {
  const marks = readMarkerTimes(text), patch = markerPatch(kit, marks), found = marks.times.length;
  const wanted = kit.chapters.filter(chapter => chapter.on && !chapter.own && !chapter.fixed).length, count = Object.keys(patch).length;
  const times = found + (found === 1 ? " time" : " times"), left = Math.abs(wanted - found);
  const said = !found ? (text.trim() ? "No times found in that text yet." : "")
    : found === wanted ? "Found a time for every chapter after the first."
    : found < wanted ? "Found " + times + " for " + wanted + " chapters. The last " + (left === 1 ? "one is not filled in." : left + " are not filled in.")
    : "Found " + times + " for " + wanted + (wanted === 1 ? " chapter" : " chapters") + ". The extra " + (left === 1 ? "one is" : left + " are") + " left out.";
  return { said: said + (found && marks.hourOff ? " The timeline starts at one hour, so that hour is taken off." : ""), patch, count };
}

export function createPackagingPublish(ctx: PackagingContext): PackagingPublish {
  const { document, ports } = ctx, window = ports.window;
  const root = element(document, "div", "pk pub"), form = createPublishForm(document), preview = createPublishPreview(document, ports);
  let sources = NO_SOURCES, pasting = false, rowIds: ReadonlySet<string> = new Set();
  const lost = createLostWords(document, ports, id => rowIds.has(id), form.lineBoxes);
  form.root.prepend(lost.root);
  root.append(form.root, preview.root);
  let focusNext: { readonly id: string; readonly input: string } | null = null;

  const fieldsOf = (packaging: Packaging | undefined): PublishFields => packaging?.publish ?? {};
  const fields = (): PublishFields => fieldsOf(ctx.packaging());
  const storedKit = (): PublishKit => publishKit(sources, fields());
  const shown = (): boolean => root.isConnected && !root.closest("[hidden]");
  const changes = (patch: PublishPatch): boolean => Object.entries(patch).some(([key, value]) => (fields()[key] ?? null) !== value);

  function storedText(box: HTMLInputElement): string {
    const at = placeOf(box), kit = storedKit();
    if (!at) return kit.length === null ? "" : formatDuration(kit.length);
    if (at.field === "at") { const time = kit.chapters.find(row => row.ref === at.ref)?.at ?? null; return time === null ? "" : formatDuration(time); }
    if (at.kind === "credit") { const row = kit.credits.find(item => item.ref === at.ref); return (at.field === "role" ? row?.role : row?.name) ?? ""; }
    if (at.kind === "link") { const row = kit.links.find(item => item.ref === at.ref); return (at.field === "url" ? row?.url : row?.name) ?? ""; }
    return kit.chapters.find(row => row.ref === at.ref)?.name ?? "";
  }

  function sourceText(at: RowPlace): string {
    if (at.kind === "chapter") return sources.scenes.find(item => item.ref === at.ref)?.name ?? "";
    if (at.kind === "link") return sources.links.find(item => item.ref === at.ref)?.name ?? "";
    const credit = sources.credits.find(item => item.ref === at.ref);
    return (at.field === "role" ? credit?.role : credit?.name) ?? "";
  }

  function typedPatch(box: HTMLInputElement): PublishPatch | null {
    const at = placeOf(box), typed = box.value.trim();
    let value: PublishValue | null;
    if (isTime(box)) {
      value = readPublishTime(typed);
      if (Number.isNaN(value) || value !== null && ((value as number) > PUBLISH_SECONDS_MAX || !at && value === 0)) return null;
    } else {
      const text = at?.field === "url" && BARE_ADDRESS.test(typed) ? "https://" + typed : typed;
      value = !text || at && text === sourceText(at) ? null : text;
    }
    if (!at) return { length: value };
    const key = publishKey(at.kind, at.ref, at.field), patch: Record<string, PublishValue | null> = { [key]: value };
    if (at.own) patch[publishKey(at.kind, at.ref, "own")] = true;
    else if (at.kind === "credit" && at.field === "name" && typed && !storedKit().credits.find(row => row.ref === at.ref)?.on) patch[publishKey("credit", at.ref, "on")] = true;
    return patch;
  }

  function overlaid(patches: readonly PublishPatch[]): PublishFields {
    return normalizePublish(Object.assign({ ...fields() }, ...patches)) ?? {};
  }

  function liveKit(): PublishKit {
    const typed = [...form.lineBoxes()].filter(touched).map(typedPatch).filter(patch => patch !== null);
    return publishKit(sources, overlaid([...typed, { opening: form.opening.value, ending: form.ending.value }]));
  }

  const usualOn = (ending: string): boolean => !!ending && ports.usualEnding.get()?.trim() === ending;

  function follow(): void {
    const kit = liveKit();
    form.follow(kit, usualOn(storedKit().ending));
    preview.draw(ctx.packaging(), kit);
    if (pasting) { const marks = markerWords(storedKit(), form.marks.value); form.sayMarks(marks.said, marks.count > 0); }
  }

  function draw(): void {
    sources = ports.publishSources();
    // why: a row a co-writer removed stays while it still holds words typed here, and leaving the box writes it back
    const typing = [...form.lineBoxes()].filter(touched).flatMap(function (box) {
      const at = placeOf(box);
      return at?.own ? [{ [publishKey(at.kind, at.ref, "own")]: true }] : [];
    });
    const kit = publishKit(sources, overlaid(typing));
    rowIds = new Set((["chapter", "link", "credit"] as const).flatMap(kind => kit[`${kind}s`].map(row => kind + "-" + row.ref)));
    lost.rescue();
    form.draw(kit, sources, pasting);
    follow();
    if (!focusNext) return;
    const box = form.root.querySelector<HTMLInputElement>('[data-id="' + focusNext.id + '"] [data-input="' + focusNext.input + '"]');
    if (!box) return;
    focusNext = null;
    box.focus();
  }

  function refresh(): void {
    if (shown()) draw();
  }

  function commitLine(box: HTMLInputElement): void {
    if (!touched(box)) { box.value = box.defaultValue; box.removeAttribute("aria-invalid"); return; }
    const patch = typedPatch(box);
    if (!patch) {
      box.setAttribute("aria-invalid", "true");
      ports.notices.show("Type a time like 1:05.", "warn");
      return;
    }
    const stored = storedText(box), mine = isTime(box) ? box.value.trim() && formatDuration(readPublishTime(box.value) as number) : box.value;
    const told = replacing(box, ports.collaboration.snapshot().active ? stored : null, ports.notices, mine);
    if (changes(patch) && !ports.writers.setPublish(patch)) return;
    const at = placeOf(box);
    box.defaultValue = box.value = mine.trim() || (at && !isTime(box) ? sourceText(at) : "");
    box.removeAttribute("aria-invalid");
    told();
    refresh();
  }

  function commitArea(box: HTMLTextAreaElement): void {
    if (!touched(box)) return;
    const key = box === form.opening ? "opening" : "ending", held = fields()[key], stored = typeof held === "string" ? held : "";
    const usual = key === "ending" && usualOn(stored.trim());
    const note = noteToSave(box, stored, PUBLISH_TEXT_MAX, ports.notices);
    if (!note) return;
    const text = (publishValue(key, note.text) ?? "") as string;
    if (text !== stored && !ports.writers.setPublish({ [key]: text || null })) return;
    box.defaultValue = note.text;
    if (usual) ports.usualEnding.set(text.trim() || null);
    note.wrote();
  }

  const boxes = openBoxGroup<HTMLInputElement | HTMLTextAreaElement>(
    { boxes: form.lineBoxes, commit: box => { commitLine(box as HTMLInputElement); },
      name: box => boxName("the " + (box.getAttribute("aria-label") ?? "").toLowerCase(), isTime(box as HTMLInputElement) ? "" : box.defaultValue, "Publish kit") },
    { boxes: () => [form.opening, form.ending], notes: true, commit: box => { commitArea(box as HTMLTextAreaElement); },
      name: box => boxName("the description " + (box === form.opening ? "opening" : "ending"), "", "Publish kit") }
  );

  function add(kind: PublishRowKind): void {
    const ref = ownPublishRef(ports.newId());
    focusNext = { id: kind + "-" + ref, input: kind === "chapter" ? "at" : kind === "link" ? "name" : "role" };
    if (ports.writers.setPublish({ [publishKey(kind, ref, "own")]: true })) refresh();
    else focusNext = null;
  }

  function goTo(to: string): void {
    const part = form.root.querySelector<HTMLElement>('[data-id="' + to + '"]') ?? form.root.querySelector<HTMLElement>('[data-sec="' + to + '"]');
    const box = [...part?.querySelectorAll<HTMLElement>("input:not(.pub-check), textarea") ?? []].find(item => !item.closest("[hidden]"));
    if (!box) return;
    box.focus({ preventScroll: true });
    box.scrollIntoView?.({ block: "center", behavior: window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
  }

  function setPasting(on: boolean): void {
    pasting = on;
    form.marks.value = "";
    draw();
    if (on) form.marks.focus();
    else form.root.querySelector<HTMLElement>('[data-act="paste"]')?.focus();
  }

  function run(act: string, target: HTMLElement): void {
    const row = target.closest<HTMLElement>(".pub-row"), at = target.closest(".pub-row") && /^(chapter|link|credit)-(.+)$/.exec(row?.dataset.id ?? "");
    if (act === "first-beat") {
      if (ports.writers.setPublish({ opening: sources.firstWords })) refresh();
      form.opening.focus();
    } else if (act === "paste") setPasting(!pasting);
    else if (act === "paste-cancel") setPasting(false);
    else if (act === "fill") {
      const { patch, count } = markerWords(storedKit(), form.marks.value);
      if (!count || !ports.writers.setPublish(patch)) return;
      setPasting(false);
      ports.notices.show("Filled in " + count + (count === 1 ? " time." : " times."));
    } else if (act === "add-chapter") add("chapter");
    else if (act === "add-link") add("link");
    else if (act === "add-credit") add("credit");
    else if (act === "usual") {
      const ending = storedKit().ending;
      ports.usualEnding.set(usualOn(ending) ? null : ending || null);
      follow();
    } else if (act === "join" && at) {
      if (ports.writers.setPublish({ [publishKey("chapter", at[2] as string, "on")]: false })) refresh();
    } else if (act === "remove" && at && row) {
      const kind = at[1] as PublishRowKind;
      row.querySelectorAll("input").forEach(function (box) { box.value = box.defaultValue; });
      if (ports.writers.setPublish(rowPatch(fields(), kind, at[2] as string), kind.charAt(0).toUpperCase() + kind.slice(1) + " removed")) refresh();
    }
  }

  function onClick(event: MouseEvent): void {
    const target = event.target instanceof window.Element ? event.target.closest<HTMLElement>("button") : null;
    if (!target || !root.contains(target)) return;
    if (target.dataset.to) goTo(target.dataset.to);
    else if (preview.root.contains(target)) preview.act(target);
    else if (target.dataset.act) run(target.dataset.act, target);
  }

  function onChange(event: Event): void {
    const box = event.target;
    if (!(box instanceof window.HTMLInputElement) || !box.matches(".pub-check")) return;
    const at = placeOf(box);
    if (at && ports.writers.setPublish({ [publishKey(at.kind, at.ref, "on")]: box.checked })) refresh();
    else follow();
  }

  function onFocusIn(event: FocusEvent): void {
    const box = event.target instanceof window.Element ? event.target : null;
    if (box instanceof window.HTMLInputElement && isTime(box) && !touched(box)) box.select();
    preview.light(box?.closest<HTMLElement>(".pub-row")?.dataset.id ?? box?.closest<HTMLElement>("[data-sec]")?.dataset.sec ?? null);
  }

  function onFocusOut(event: FocusEvent): void {
    preview.light(null);
    const box = event.target;
    if (box === form.opening || box === form.ending) { commitArea(box as HTMLTextAreaElement); refresh(); }
    else if (box instanceof window.HTMLInputElement && box.matches(".pub-field, .pub-time")) commitLine(box);
  }

  function onInput(event: Event): void {
    const box = event.target;
    // why: a tick fires input before change, and drawing here would put the stored tick back first
    if (box instanceof window.HTMLInputElement && box.matches(".pub-check")) return;
    if (box instanceof window.HTMLInputElement) box.removeAttribute("aria-invalid");
    follow();
  }

  function moveTime(box: HTMLInputElement, by: number): HTMLInputElement | undefined {
    const times = [...form.root.querySelectorAll<HTMLInputElement>(".pub-list .pub-time")].filter(item => !item.closest("[hidden]"));
    const at = times.indexOf(box);
    return at < 0 ? undefined : times[at + by];
  }

  function onKeyDown(event: KeyboardEvent): void {
    const box = event.target;
    if (event.isComposing || !(box instanceof window.HTMLInputElement) || !box.matches(".pub-field, .pub-time")) return;
    if (event.key === "Escape") {
      box.value = box.defaultValue;
      follow();
      box.blur();
      return;
    }
    const step = isTime(box) && (event.key === "ArrowUp" ? -1 : event.key === "ArrowDown" ? 1 : 0);
    if (event.key !== "Enter" && !step) return;
    event.preventDefault();
    const next = isTime(box) ? moveTime(box, step || 1) : undefined;
    if (next) next.focus();
    else if (!step) box.blur();
  }

  const listeners: [EventTarget, string, EventListener][] = [
    [root, "click", onClick as EventListener],
    [form.root, "change", onChange],
    [form.root, "input", onInput],
    [form.root, "focusin", onFocusIn as EventListener],
    [form.root, "focusout", onFocusOut as EventListener],
    [form.root, "keydown", onKeyDown as EventListener]
  ];
  listeners.forEach(function ([target, type, listener]) { target.addEventListener(type, listener); });
  const offArrived = ports.pictures.onArrived(function () { if (shown()) follow(); });

  return {
    root,
    boxes,
    render: draw,
    refresh,
    clear: function () {
      for (const box of form.root.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>("input, textarea")) box.value = box.defaultValue;
      form.marks.value = "";
      pasting = false;
      focusNext = null;
      lost.clear();
      preview.clear();
    },
    dispose: function () {
      offArrived();
      listeners.forEach(function ([target, type, listener]) { target.removeEventListener(type, listener); });
      root.remove();
    }
  };
}
