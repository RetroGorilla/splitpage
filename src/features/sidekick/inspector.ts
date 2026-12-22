import { escapeHtml } from "../../core/document/text-policy.ts";
import type { SidekickItem, SidekickSection } from "./beat-tab.ts";

export interface InspectorPlace {
  readonly section: SidekickSection;
  readonly index: number;
}

function field(label: string, value: string): string {
  if (!value) return "";
  return '<div class="sk-field"><dt>' + escapeHtml(label) + '</dt><dd>' + escapeHtml(value) + '</dd></div>';
}

function fieldsHtml(item: SidekickItem): string {
  if (item.kind === "tag") {
    return field("Category", item.category) + field("Status", item.status) + field("Owner", item.owner) +
      field("Beats", item.beats.join(", ")) + field("Notes", item.notes);
  }
  if (item.kind === "shot") {
    return field("Shot", item.number) + field("Status", item.status) + field("Location", item.location) +
      field("Owner", item.owner) + field("Cuts against", item.cutsAgainst) + field("Notes", item.notes);
  }
  return field("On", item.quote) + field("From", item.author) + field("Comment", item.body) +
    field("Replies", item.replies ? String(item.replies) : "");
}

function titleOf(item: SidekickItem): string {
  if (item.kind === "comment") return item.quote ? "“" + item.quote + "”" : "Comment";
  return item.name;
}

function openLabel(item: SidekickItem, section: SidekickSection): string {
  if (item.kind === "tag") return section.id === "post" ? "Show in Post" : "Show in Production";
  if (item.kind === "shot") return "Open shot";
  return "Open thread";
}

export function inspectedItem(place: InspectorPlace): SidekickItem | null {
  return place.section.items[place.index] ?? null;
}

export function inspectorHtml(place: InspectorPlace): string {
  const item = inspectedItem(place);
  if (!item) return "";
  const total = place.section.items.length;
  return '<div class="sk-inspector" data-section="' + place.section.id + '">' +
    '<div class="sk-insp-bar">' +
      '<button type="button" class="sk-back" data-inspector="back" title="Back (Esc)" aria-keyshortcuts="Escape">← Back</button>' +
      '<span class="sk-insp-pos">' + (place.index + 1) + '/' + total + '</span>' +
      '<span class="sk-steps">' +
        '<button type="button" class="sk-step" data-inspector="prev" aria-label="Previous" title="Previous"' + (place.index <= 0 ? " disabled" : "") + '>‹</button>' +
        '<button type="button" class="sk-step" data-inspector="next" aria-label="Next" title="Next"' + (place.index >= total - 1 ? " disabled" : "") + '>›</button>' +
      '</span>' +
    '</div>' +
    '<p class="sk-insp-kind">' + escapeHtml(place.section.title) + '</p>' +
    '<h3 class="sk-insp-title" tabindex="-1">' + escapeHtml(titleOf(item)) + '</h3>' +
    '<dl class="sk-fields">' + fieldsHtml(item) + '</dl>' +
    '<div class="sk-insp-foot"><button type="button" class="btn-outline is-small" data-inspector="open">' + escapeHtml(openLabel(item, place.section)) + '</button></div>' +
  '</div>';
}

export function steppedPlace(place: InspectorPlace, by: number): InspectorPlace {
  const total = place.section.items.length;
  const index = Math.max(0, Math.min(total - 1, place.index + by));
  return { section: place.section, index };
}
