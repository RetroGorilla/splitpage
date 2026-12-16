import type { PackagingPair, PackagingTitle } from "../../core/document/packaging.ts";
import { formatDuration } from "../../core/production/timing.ts";
import { element, icon, iconButton, pairLabel, reconcile } from "./parts.ts";
import type { PackagingContext } from "./parts.ts";

export interface PackagingRail {
  readonly root: HTMLElement;
  readonly render: () => void;
  readonly dispose: () => void;
}

function pick<T>(list: readonly T[], not: T | null): T | null {
  const choices = list.length > 1 ? list.filter(function (item) { return item !== not; }) : list;
  return choices.length ? choices[Math.floor(Math.random() * choices.length)] as T : null;
}

export function createPackagingRail(ctx: PackagingContext): PackagingRail {
  const document = ctx.document;
  const window = ctx.ports.window;
  const root = element(document, "aside", "pk-rail");
  root.setAttribute("aria-label", "Pairing");

  const stage = element(document, "section", "pk-stage");
  const stageHead = element(document, "div", "pk-head");
  const feedToggle = element(document, "div", "pk-feed-toggle");
  feedToggle.setAttribute("role", "group");
  feedToggle.setAttribute("aria-label", "Feed background");
  ["dark", "light"].forEach(function (theme) {
    const b = element(document, "button", "", theme === "dark" ? "Dark" : "Light");
    b.type = "button";
    b.dataset.feed = theme;
    feedToggle.append(b);
  });
  stageHead.append(element(document, "h2", "", "Preview"), element(document, "span", "pk-spacer"), feedToggle);
  const feed = element(document, "div", "pk-feed");
  const big = element(document, "div", "pk-card-big");
  const bigFrame = element(document, "div", "pk-card-frame");
  const bigImg = element(document, "img");
  bigImg.alt = "";
  const bigDur = element(document, "span", "pk-dur");
  bigFrame.append(bigImg, bigDur);
  const bigMeta = element(document, "div", "pk-card-meta");
  const avatar = element(document, "span", "pk-avatar", "Y");
  avatar.setAttribute("aria-hidden", "true");
  const bigText = element(document, "div");
  const bigTitle = element(document, "p", "pk-card-title");
  bigText.append(bigTitle, element(document, "div", "pk-card-channel", "Your channel"));
  bigMeta.append(avatar, bigText);
  big.append(bigFrame, bigMeta);
  const small = element(document, "div", "pk-card-small");
  const smallFrame = element(document, "div", "pk-card-frame");
  const smallImg = element(document, "img");
  smallImg.alt = "";
  const smallDur = element(document, "span", "pk-dur");
  smallFrame.append(smallImg, smallDur);
  const smallText = element(document, "div");
  const smallTitle = element(document, "p", "pk-card-title");
  smallText.append(smallTitle, element(document, "div", "pk-card-channel", "Your channel"));
  small.append(smallFrame, smallText);
  feed.append(big, small);
  const stageActions = element(document, "div", "pk-stage-actions");
  const keep = element(document, "button", "btn btn-accent pk-keep");
  keep.type = "button";
  const shuffle = element(document, "button", "btn pk-shuffle");
  shuffle.type = "button";
  shuffle.append(icon(document, "i-shuffle"), document.createTextNode("Shuffle"));
  shuffle.title = "Try another thumbnail and title";
  stageActions.append(keep, shuffle);
  stage.append(stageHead, feed, stageActions);

  const pairs = element(document, "section", "pk-pairs-section");
  const pairsHead = element(document, "div", "pk-head");
  const pairCount = element(document, "span", "pk-count");
  pairsHead.append(element(document, "h2", "", "Kept pairs"), pairCount);
  const pairList = element(document, "ul", "pk-pairs");
  pairs.append(pairsHead, pairList);
  root.append(stage, pairs);

  let theme = document.documentElement.getAttribute("data-theme") === "dark" ? "dark" : "light";
  let listed: unknown = null;

  function titleOf(id: string | null): PackagingTitle | null {
    return ctx.packaging()?.titles.find(function (t) { return t.id === id; }) ?? null;
  }

  function makePairRow(pair: PackagingPair): HTMLElement {
    const row = element(document, "li", "pk-pair");
    row.dataset.id = pair.id;
    const load = element(document, "button", "pk-pair-load");
    load.type = "button";
    load.title = "Show this pair in the preview";
    load.append(element(document, "span", "pk-pair-id"), element(document, "span", "pk-pair-title"));
    row.append(load, iconButton(document, "remove", "i-close", ""));
    return row;
  }

  function fillPairRow(row: HTMLElement, label: string, text: string): void {
    const id = row.querySelector(".pk-pair-id"), title = row.querySelector(".pk-pair-title");
    if (id) id.textContent = label;
    if (title) title.textContent = text;
    const remove = row.querySelector('[data-act="remove"]');
    remove?.setAttribute("aria-label", "Remove pair " + label);
    remove?.setAttribute("title", "Remove pair " + label);
  }

  const noPairs = element(document, "li", "pk-empty", "Keep a pair you like to compare it later.");

  function render(): void {
    const packaging = ctx.packaging();
    const chosen = ctx.selected();
    const thumbs = packaging ? packaging.thumbnails : [];
    const thumbIndex = thumbs.findIndex(function (t) { return t.id === chosen.thumb; });
    const thumb = thumbIndex >= 0 ? thumbs[thumbIndex] : undefined;
    const title = titleOf(chosen.title);
    feed.dataset.feed = theme;
    feedToggle.querySelectorAll<HTMLButtonElement>("[data-feed]").forEach(function (b) {
      b.setAttribute("aria-pressed", b.dataset.feed === theme ? "true" : "false");
    });
    const url = thumb ? ctx.ports.pictures.urlFor(thumb.imageRef.sha256) : null;
    [bigImg, smallImg].forEach(function (img) {
      if (url) img.src = url;
      else img.removeAttribute("src");
      img.hidden = !url;
    });
    const duration = formatDuration(ctx.ports.readSeconds());
    bigDur.textContent = duration;
    smallDur.textContent = duration;
    [bigTitle, smallTitle].forEach(function (p) {
      p.textContent = title ? title.text : "Pick a title";
      p.classList.toggle("is-empty", !title);
    });
    const kept = !!(packaging && thumb && title && packaging.pairs.some(function (p) { return p.thumb === thumb.id && p.title === title.id; }));
    const keepText = kept ? "Already kept" : "Keep this pair";
    if (keep.textContent !== keepText) keep.replaceChildren(icon(document, kept ? "i-check" : "i-plus"), document.createTextNode(keepText));
    keep.disabled = kept || !thumb || !title;
    shuffle.disabled = !packaging || (thumbs.length < 2 && packaging.titles.length < 2);
    if (listed === packaging && listed) return;
    listed = packaging;
    const pairItems = packaging ? packaging.pairs : [];
    pairCount.textContent = pairItems.length ? String(pairItems.length) : "";
    reconcile(pairList, pairItems, makePairRow, function (row, p) {
      fillPairRow(row, packaging ? pairLabel(packaging, p.thumb, p.title) : "", titleOf(p.title)?.text ?? "");
    }, pairItems.length ? [] : [noPairs]);
  }

  function onClick(event: MouseEvent): void {
    const target = event.target instanceof window.Element ? event.target : null;
    if (!target) return;
    const themeButton = target.closest<HTMLElement>("[data-feed]");
    if (themeButton && feedToggle.contains(themeButton)) {
      theme = themeButton.dataset.feed === "dark" ? "dark" : "light";
      render();
      return;
    }
    if (target.closest(".pk-keep")) {
      const chosen = ctx.selected();
      if (chosen.thumb && chosen.title) ctx.ports.writers.addPair(chosen.thumb, chosen.title);
      return;
    }
    if (target.closest(".pk-shuffle")) {
      const packaging = ctx.packaging();
      if (!packaging) return;
      const chosen = ctx.selected();
      const thumb = pick(packaging.thumbnails.map(function (t) { return t.id; }), chosen.thumb);
      const title = pick(packaging.titles.map(function (t) { return t.id; }), chosen.title);
      ctx.select({ thumb, title });
      return;
    }
    const pair = target.closest<HTMLElement>(".pk-pair");
    const kept = pair?.dataset.id ? ctx.packaging()?.pairs.find(function (p) { return p.id === pair.dataset.id; }) : undefined;
    if (!kept) return;
    if (target.closest('[data-act="remove"]')) ctx.ports.writers.removePair(kept.id);
    else ctx.select({ thumb: kept.thumb, title: kept.title });
  }

  const listeners: [EventTarget, string, EventListener][] = [
    [root, "click", onClick as EventListener]
  ];
  listeners.forEach(function ([target, type, listener]) { target.addEventListener(type, listener); });

  return {
    root,
    render,
    dispose: function () {
      listeners.forEach(function ([target, type, listener]) { target.removeEventListener(type, listener); });
      root.remove();
    }
  };
}
