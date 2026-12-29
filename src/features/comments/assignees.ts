import { commentMatchesFilterMode } from "../../core/document/comments.ts";
import { normalizeTagName } from "../../core/document/tags.ts";
import { escapeHtml, typedText } from "../../core/document/text-policy.ts";

type AssigneeSource = {
  readonly people: readonly { readonly name?: string | null | undefined }[];
  readonly comments: readonly {
    readonly author: string;
    readonly assignee?: string;
    readonly resolved?: unknown;
    readonly replies: readonly { readonly author: string }[];
  }[];
};

function filterValue(name: string) {
  // why: the built-in filters match exact tokens, but assignee names are case-insensitive
  return name === "me" || name === "__unassigned__" ? name.toUpperCase() : name;
}

export function createCommentAssignees(doc: AssigneeSource, mode: string) {
  const names = new Map<string, string>();
  const counts = new Map<string, number>();
  let total = 0, unassigned = 0;

  function add(name: string | null | undefined, assigned = false) {
    const clean = typedText(name || "").trim();
    if (!clean || (!assigned && clean === "Anonymous")) return;
    const key = normalizeTagName(clean);
    if (!names.has(key)) names.set(key, clean);
  }

  for (const person of doc.people ?? []) add(person.name);
  for (const comment of doc.comments) {
    add(comment.author);
    for (const reply of comment.replies ?? []) add(reply.author);
    const assignee = comment.assignee;
    add(assignee, true);
    if (!commentMatchesFilterMode(comment, mode)) continue;
    total++;
    if (!assignee) unassigned++;
    else {
      const key = normalizeTagName(assignee);
      counts.set(key, (counts.get(key) ?? 0) + 1);
    }
  }
  const choices = [...names].sort((a, b) => a[1].localeCompare(b[1]))
    .map(([key, name]) => ({ key, html: escapeHtml(name) }));

  function optionsHtml(current: string | undefined) {
    const selected = normalizeTagName(current);
    let html = current ? '<option value="">Unassigned</option>' : '<option value="" selected>Assign…</option>';
    for (const choice of choices) {
      html += '<option value="' + choice.html + '"' + (choice.key === selected ? " selected" : "") + '>' + choice.html + '</option>';
    }
    return html;
  }

  function renderFilter(select: HTMLSelectElement, current: string, me: string) {
    const special = current === "" || current === "me" || current === "__unassigned__";
    const key = normalizeTagName(current);
    let html = '<option value="">Everyone (' + total + ')</option>' +
      '<option value="me">Assigned to me (' + (counts.get(normalizeTagName(me)) ?? 0) + ')</option>' +
      '<option value="__unassigned__">Unassigned (' + unassigned + ')</option>';
    for (const choice of choices) {
      html += '<option value="' + filterValue(choice.html) + '">' + choice.html + ' (' + (counts.get(choice.key) ?? 0) + ')</option>';
    }
    if (!special && !names.has(key)) {
      html += '<option value="' + escapeHtml(current) + '">' + escapeHtml(current) + ' (' + (counts.get(key) ?? 0) + ')</option>';
    }
    select.innerHTML = html;
    select.value = special ? current : filterValue(names.get(key) ?? current);
  }

  return { optionsHtml, renderFilter };
}
