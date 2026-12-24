import { escapeHtml } from "../../core/document/text-policy.ts";
import type { PresentedProductionEntry } from "../../core/production/index.ts";
import type { OpenBoxGroup } from "../../application/editing/open-boxes.ts";
import { addFormBoxes } from "../common/open-boxes.ts";
import { tagStatusLampHtml } from "../common/tag-status.ts";
import type { createViewLifetime } from "../common/view-lifetime.ts";
import { overviewHeading, overviewSummary, productionOverview } from "./overview-model.ts";
import type { OverviewAttention, OverviewCrewLine, OverviewNextUp, OverviewRow, OverviewSegmentId, ProductionOverview } from "./overview-model.ts";
import type { TagSheetPorts } from "./ports.ts";
import { ON_SET_CATEGORIES, sheetEntries, sheetIconHtml } from "./sheet-table.ts";
import type { TagSheetRenderContext, TagSheetView } from "./sheet-table.ts";

type OverviewPorts = Pick<TagSheetPorts, "document" | "production" | "footage" | "writers" | "overview" | "personColors" | "sessions">;

export interface OverviewViewHooks {
  readonly freshRoot: (host: HTMLElement, className: string) => HTMLElement;
  readonly scoped: (root: HTMLElement) => ReturnType<typeof createViewLifetime> | null;
  readonly onReplaced: (clear: () => void) => void;
  readonly boxes: (group: OpenBoxGroup) => void;
}

const HOW_TO: Readonly<Record<string, { readonly open: string; readonly close: string; readonly prefix: string; readonly sample: string }>> = {
  prop: { open: "[", close: "]", prefix: "Prop:", sample: "kettle" },
  location: { open: "{", close: "}", prefix: "Loc:", sample: "harbour wall" },
  cast: { open: "^", close: "^", prefix: "Cast:", sample: "Mara" },
  gear: { open: "<", close: ">", prefix: "Gear:", sample: "gimbal" }
};

const SEGMENT_LABELS: Readonly<Record<OverviewSegmentId, string>> = {
  needed: "needed", sourcing: "sourcing", have: "have it", returned: "returned", tofilm: "to film", filmed: "filmed"
};

const ATTENTION_ICONS: Readonly<Record<OverviewAttention["kind"], string>> = { owner: "i-person", location: "i-pin", gear: "i-box" };

function lampHtml(id: OverviewSegmentId): string {
  return id === "tofilm" || id === "filmed" ? '<span class="ov-lamp is-' + id + '" aria-hidden="true"></span>' : tagStatusLampHtml(id);
}

function trackHtml(row: OverviewRow): string {
  const shown = row.segments.filter(seg => seg.count > 0);
  const label = shown.map(seg => seg.count + " " + SEGMENT_LABELS[seg.id]).join(", ");
  return '<div class="ov-track" role="img" aria-label="' + escapeHtml(label) + '">' +
    shown.map(seg => '<i class="is-' + seg.id + '" style="flex-grow:' + seg.count + '"></i>').join("") + '</div>' +
    '<div class="ov-legend">' + shown.map(seg => '<span>' + lampHtml(seg.id) + '<b>' + seg.count + '</b> ' + escapeHtml(SEGMENT_LABELS[seg.id]) + '</span>').join("") + '</div>';
}

function chipHtml(row: OverviewRow, next: OverviewNextUp): string {
  return '<button type="button" class="ov-chip is-' + next.status + '" data-cat="' + row.id + '" data-ov-open="' + escapeHtml(next.key) + '" title="' +
    escapeHtml("Open " + next.name) + '">' + (next.status === "sourcing" ? tagStatusLampHtml("sourcing") : "") + '<span>' + escapeHtml(next.name) + '</span></button>';
}

function nextHtml(row: OverviewRow): string {
  if (!row.next.length) return '<span class="ov-faint">' + (row.id === "broll" ? "All filmed" : "All in hand") + '</span>';
  return row.next.map(next => chipHtml(row, next)).join("") + (row.more ? '<span class="ov-more">+' + row.more + '</span>' : "");
}

function howHtml(row: OverviewRow): string {
  const how = HOW_TO[row.id];
  if (!how) {
    return '<div class="ov-how">Start a Visual line with <code>B-roll:</code> and describe the shot</div>' +
      '<div class="ov-how"><span class="ov-typed">B-roll: gulls over the nets</span></div>';
  }
  return '<div class="ov-how">Wrap words in <code>' + escapeHtml(how.open + " " + how.close) + '</code> or type <code>' + escapeHtml(how.prefix) +
      '</code> then <kbd>Tab</kbd></div>' +
    '<div class="ov-how"><span class="ov-typed">' + escapeHtml(how.open + how.sample + how.close) + '</span>' + sheetIconHtml("i-arrow-right", "ov-arrow") +
      '<span class="ov-chip is-example" data-cat="' + row.id + '">' + escapeHtml(how.sample) + '</span></div>';
}

function rowHtml(row: OverviewRow): string {
  const head = '<div class="ov-cat"><span class="ov-dot" aria-hidden="true"></span><span>' + escapeHtml(row.label) + '</span><span class="ov-n">' + row.total + '</span></div>';
  if (!row.total) return '<div class="ov-row is-empty" data-cat="' + row.id + '" data-ov-row="' + row.id + '">' + head + howHtml(row) + '<div></div></div>';
  return '<div class="ov-row" data-cat="' + row.id + '" data-ov-row="' + row.id + '">' + head + '<div class="ov-progress">' + trackHtml(row) + '</div>' +
    '<div class="ov-next">' + nextHtml(row) + '</div>' +
    '<div class="ov-go"><button type="button" class="ov-link" data-ov-view="' + escapeHtml(row.view) + '">' + escapeHtml(row.viewLabel) +
      sheetIconHtml("i-arrow-right") + '</button></div></div>';
}

function attentionHtml(items: readonly OverviewAttention[]): string {
  if (!items.length) return "";
  return '<section class="ov-panel ov-attention" aria-labelledby="ov-attention-title"><div class="ov-panel-h"><h3 id="ov-attention-title">Needs attention</h3>' +
    '<span class="ov-sub">' + items.length + '</span></div><ul class="ov-att">' + items.map(item => '<li data-ov-attention="' + item.kind + '">' +
      sheetIconHtml(ATTENTION_ICONS[item.kind]) + '<div class="ov-what">' + escapeHtml(item.title) + '<small>' + escapeHtml(item.detail) + '</small></div>' +
      '<button type="button" class="ov-link" data-ov-view="' + escapeHtml(item.view) + '">' + escapeHtml(item.viewLabel) + sheetIconHtml("i-arrow-right") + '</button></li>').join("") +
    '</ul></section>';
}

function demoHtml(): string {
  return '<section class="ov-panel" aria-labelledby="ov-demo-title"><div class="ov-panel-h"><h3 id="ov-demo-title">Try it</h3><span class="ov-sub">either column</span></div>' +
    '<div class="ov-demo"><div class="ov-line is-typed">Grab the [gaffer tape] in the {kitchen}.</div>' +
    '<div class="ov-down">' + sheetIconHtml("i-arrow-down") + '</div>' +
    '<div class="ov-line">Grab the <span class="tag-sample" data-tag-cat="prop">gaffer tape</span> in the <span class="tag-sample" data-tag-cat="location">kitchen</span>.</div>' +
    '<p>Each tag becomes one item. Mention the kitchen again in another beat and it joins the same item.</p></div></section>';
}

function crewFormHtml(cancel: boolean): string {
  return '<form class="ov-add-crew" data-ov-crew-form><input type="text" class="sheet-person-name ev-field" name="name" maxlength="60" ' +
    'placeholder="Crew member name…" aria-label="Crew member name"><button type="submit" class="btn-outline is-small">Add</button>' +
    (cancel ? '<button type="button" class="tag-quiet-btn" data-ov-crew="cancel">Cancel</button>' : "") + '</form>';
}

export function createOverviewView(ports: OverviewPorts, hooks: OverviewViewHooks): TagSheetView {
  let adding = false;
  let kept: { docId: string | null; form: HTMLFormElement } | null = null;
  hooks.onReplaced(() => { adding = false; kept = null; });
  hooks.boxes(addFormBoxes("the new crew member in Overview", () => kept?.form, form => {
    const name = form.querySelector<HTMLInputElement>("input[name='name']")?.value.trim() ?? "";
    if (name && ports.writers.addPerson(name).held) return false;
    adding = true;
    return true;
  }));

  function onSetItems(): PresentedProductionEntry[] {
    return sheetEntries(ports).filter(item => ON_SET_CATEGORIES.includes(item.cat.id));
  }

  function model(): ProductionOverview {
    const doc = ports.document.current();
    const numbering = ports.document.numbering();
    return productionOverview(onSetItems(), doc ? ports.footage.entries() : [], {
      rows: doc?.rows ?? [],
      people: doc?.people ?? [],
      scenes: numbering.scenes,
      beatNumber: rowId => numbering.beats[rowId]?.full ?? ""
    });
  }

  function crewLineHtml(line: OverviewCrewLine): string {
    const initial = line.personId === null ? "?" : (Array.from(line.name.trim())[0] ?? "?").toUpperCase();
    const avatar = line.personId === null
      ? '<span class="person-avatar is-nobody" aria-hidden="true">?</span>'
      : '<span class="person-avatar" style="--presence:' + escapeHtml(ports.personColors.personColor(line.name)) + '" aria-hidden="true">' + escapeHtml(initial) + '</span>';
    return '<li' + (line.personId === null ? ' data-ov-nobody' : "") + '><span class="tag-owner">' + avatar + '<span class="tag-owner-name">' + escapeHtml(line.name) + '</span></span>' +
      '<span class="ov-load">' + line.items + ' item' + (line.items === 1 ? "" : "s") + ' · ' +
      (line.toPrep ? '<em>' + line.toPrep + ' to prep</em>' : '0 to prep') + '</span></li>';
  }

  function crewHtml(view: ProductionOverview, formShown: boolean): string {
    const people = view.crew.filter(line => line.personId !== null).length;
    const head = '<div class="ov-panel-h"><h3 id="ov-crew-title">Crew</h3>' + (people ? "" : '<span class="ov-sub">nobody yet</span>') +
      (view.empty || formShown ? "" : '<span class="ov-end"><button type="button" class="ov-link" data-ov-crew="start">' + sheetIconHtml("i-plus") + 'Add</button></span>') + '</div>';
    const lines = view.crew.length ? '<ul class="ov-crew">' + view.crew.map(crewLineHtml).join("") + '</ul>' : "";
    return '<section class="ov-panel" aria-labelledby="ov-crew-title">' + head + lines + (formShown ? crewFormHtml(!view.empty) : "") + '</section>';
  }

  function pageHtml(view: ProductionOverview, formShown: boolean): string {
    const action = view.empty
      ? '<button type="button" class="btn btn-accent ov-script" data-ov-script>' + sheetIconHtml("i-panel") + 'Tag in the script</button>'
      : '<button type="button" class="btn-outline is-small ov-script" data-ov-script>' + sheetIconHtml("i-panel") + 'Back to the script</button>';
    const lead = view.empty ? "Production builds itself from the words you tag in the script. Tag something and it shows up here." : overviewSummary(view);
    return '<div class="ov-head"><div><h2>' + escapeHtml(overviewHeading(view)) + '</h2><p>' + escapeHtml(lead) + '</p></div><div class="ov-acts">' + action + '</div></div>' +
      '<div class="ov-grid"><section class="ov-panel ov-ledger" aria-label="' + (view.empty ? "What production tracks" : "Readiness by category") + '">' +
        view.rows.map(rowHtml).join("") + '</section>' +
      '<div class="ov-side">' + (view.empty ? demoHtml() : attentionHtml(view.attention)) + crewHtml(view, formShown) + '</div></div>';
  }

  function focusCrewField(root: HTMLElement): void {
    root.querySelector<HTMLInputElement>("[data-ov-crew-form] input[name='name']")?.focus();
  }

  return {
    id: "overview",
    label: "Overview",
    printOnly: true,
    render(host, ctx: TagSheetRenderContext) {
      const docId = ports.document.current()?.docId ?? null;
      if (kept && kept.docId !== docId) {
        if (ports.sessions.switching()) kept.docId = docId;
        else { kept = null; adding = false; }
      }
      const view = model();
      const draft = kept?.form.querySelector<HTMLInputElement>("input[name='name']")?.value.trim() ?? "";
      // why: a peer's first tag ends the empty state mid-typing; keep the half-typed name as an open Add
      if (draft && !view.empty) adding = true;
      const formShown = view.empty || adding;
      if (!formShown) kept = null;
      const root = hooks.freshRoot(host, "tag-sheet-overview");
      root.innerHTML = pageHtml(view, formShown);
      const form = root.querySelector<HTMLFormElement>("[data-ov-crew-form]");
      if (form && kept) {
        const cancel = form.querySelector('[data-ov-crew="cancel"]');
        const keptCancel = kept.form.querySelector('[data-ov-crew="cancel"]');
        if (cancel && !keptCancel) kept.form.append(cancel);
        else if (!cancel) keptCancel?.remove();
        form.replaceWith(kept.form);
      } else if (form) kept = { docId, form };
      const life = hooks.scoped(root);
      if (!life) return;
      life.listen(root, "click", event => {
        const target = event.target as Element;
        const open = target.closest<HTMLElement>("[data-ov-open]")?.dataset["ovOpen"];
        if (open !== undefined) { ports.overview.openItem(open); return; }
        const go = target.closest<HTMLElement>("[data-ov-view]")?.dataset["ovView"];
        if (go !== undefined) { ports.overview.showView(go); return; }
        if (target.closest("[data-ov-script]")) { ports.overview.script(); return; }
        const crew = target.closest<HTMLElement>("[data-ov-crew]")?.dataset["ovCrew"];
        if (crew === "start") {
          adding = true;
          ctx.render();
          focusCrewField(root.ownerDocument.body);
        } else if (crew === "cancel") {
          adding = false;
          kept = null;
          ports.writers.dropNewPerson();
          ctx.render();
        }
      });
      life.listen(root, "submit", event => {
        const submitted = event.target as unknown as HTMLFormElement;
        if (!submitted.matches("[data-ov-crew-form]")) return;
        event.preventDefault();
        const field = submitted.elements.namedItem("name") as HTMLInputElement | null;
        const name = field?.value.trim() ?? "";
        if (!name) ports.writers.dropNewPerson();
        else if (ports.writers.addPerson(name).held) return;
        const stay = view.empty;
        adding = false;
        kept = null;
        ctx.render();
        if (stay) focusCrewField(root.ownerDocument.body);
      });
    }
  };
}
