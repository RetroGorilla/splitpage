import { buildTree } from "./tree.ts";
import type { TreeOptions, TreeParent } from "./tree.ts";
import type { CellInput, FormatMark } from "./runs.ts";
import type { TagName } from "../document/tags.ts";
import { storedImageMarkup } from "../document/text-policy.ts";

export type Where = { dir: boolean };

type TextHtml = (text: string, esc: (t: string) => string, where: Where) => string;

type HtmlOptions = TreeOptions & { textHtml?: TextHtml | null | undefined };

function escText(t: string): string {
  return t.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/\u00a0/g, "&nbsp;");
}
function escAttr(t: unknown): string {
  return escText(String(t)).replace(/"/g, "&quot;");
}

function tagAnchorStart(info: TagName): string {
  return '<span class="tag-anchor" data-tag-cat="' + escAttr(info.cat) + '" data-tag-name="' + escAttr(info.name) +
    '" contenteditable="false">';
}

const ENTITIES: Readonly<Record<string, string>> = Object.freeze({
  "&amp;": "&", "&quot;": '"', "&lt;": "<", "&gt;": ">", "&nbsp;": "\u00a0"
});

export function decodeEntities(html: string): string {
  return html.replace(/&(?:amp|quot|lt|gt|nbsp);/g, entity => ENTITIES[entity] as string);
}

export function replaceTagAnchorLabels(html: string, label: (cat: string, name: string) => TagName | null): string {
  return html.replace(/<span class="tag-anchor" data-tag-cat="([a-z]+)" data-tag-name="([^"]*)" contenteditable="false">/g,
    (opening, cat: string, encodedName: string) => {
      const name = decodeEntities(encodedName);
      const next = label(cat, name);
      return next && (next.cat !== cat || next.name !== name) ? tagAnchorStart(next) : opening;
    });
}

function mapAttributeValues(html: string, map: (value: string) => string): string {
  return html.replace(/<[a-z][a-z0-9-]*(?: [a-z0-9-]+="[^"]*")+>/g, tag => tag.replace(/"[^"]*"/g, map));
}

export function escapeHtmlAttributeAngles(html: string): string {
  return mapAttributeValues(html, value => value.replaceAll("<", "&lt;").replaceAll(">", "&gt;"));
}

export function matchesLegacyAttributeAngles(stored: unknown, canonical: string): boolean {
  if (typeof stored !== "string") return false;
  const extra = canonical.length - stored.length;
  // why: Only legacy angle brackets can account for this byte difference, so ordinary edits need no markup scan.
  if (extra <= 0 || extra % 3 !== 0 || !/&[lg]t;/.test(canonical)) return false;
  return stored === mapAttributeValues(canonical, value => value.replaceAll("&lt;", "<").replaceAll("&gt;", ">"));
}

export function storesSameText(stored: unknown, shown: CellInput, decode: (html: string) => CellInput): boolean {
  if (typeof stored !== "string") return false;
  const html = toHtml(shown);
  return html === stored || html === toHtml(decode(stored));
}

const FORMAT_TAG: Record<FormatMark, string> = { hl: "mark", b: "strong", i: "em", u: "u", s: "s" };

const OUTSIDE_DIRECTION: Where = { dir: false };
const INSIDE_DIRECTION: Where = { dir: true };

export function toHtml(cell: CellInput, opts?: HtmlOptions | null): string {
  const t = buildTree(cell, opts);
  const textHtml: (s: string, where: Where) => string = opts && opts.textHtml
    ? function (s, where) { return (opts.textHtml as TextHtml)(s, escText, where); }
    : escText;
  function render(node: TreeParent, where: Where): string {
    let out = "";
    node.kids.forEach(function (n) {
      if (n.text !== undefined) { out += textHtml(n.text, where); return; }
      if (n.br) { out += "<br>"; return; }
      if (n.atom && n.atom.atom === "image") { out += storedImageMarkup(n.atom.ref); return; }
      if (n.atom && n.atom.atom === "video") {
        out += '<a class="video-embed-card" href="' + escAttr(n.atom.href) + '" target="_blank" rel="noopener">' +
          '<span class="vec-play">\u25B6</span><span>Watch video</span><span class="vec-host">\u00B7 ' + escText(n.atom.host) + "</span></a>";
        return;
      }
      if (n.atom && n.atom.atom === "who") {
        out += '<span class="who-anchor" data-who="' + escAttr(n.atom.name) + '" contenteditable="false">' + textHtml(n.atom.text, where) + "</span>";
        return;
      }
      if (n.atom) {
        out += '<span class="broll-key" data-broll-id="' + escAttr(n.atom.id) + '" contenteditable="false">' + textHtml(n.atom.text, where) + "</span>";
        return;
      }
      const e = n.el;
      const inner = render(n, e.k === "dir" ? INSIDE_DIRECTION : where);
      if (e.k === "cmt") out += '<span class="cmt-anchor" data-cmt="' + escAttr(e.v) + '">' + inner + "</span>";
      else if (e.k === "dir") out += '<span class="stage-dir">' + inner + "</span>";
      else if (e.k === "cue") out += '<span class="audio-cue">' + inner + "</span>";
      else if (e.k === "href") out += '<a href="' + escAttr(e.v) + '" target="_blank" rel="noopener">' + inner + "</a>";
      else if (e.k === "tag") {
        out += tagAnchorStart(t.tagOf(e.v) as TagName) + inner + "</span>";
      } else {
        out += "<" + FORMAT_TAG[e.k] + ">" + inner + "</" + FORMAT_TAG[e.k] + ">";
      }
    });
    return out;
  }
  return render(t.root, OUTSIDE_DIRECTION);
}
