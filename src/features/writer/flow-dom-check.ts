const ZWSP_ALL = /\u200b/g;

export function flowDomProblems(root: HTMLElement, beats: readonly { readonly id: string; readonly el: HTMLElement | null; readonly held: string }[],
  textOf: (html: string) => string): string[] {
  const problems: string[] = [];
  for (const { id, el, held } of beats) {
    if (!el) { problems.push("beat " + id + " has no element"); continue; }
    const shown = textOf(el.innerHTML.replace(ZWSP_ALL, ""));
    if (shown !== held) problems.push("beat " + id + " shows " + JSON.stringify(shown) + " but holds " + JSON.stringify(held));
  }
  root.querySelectorAll(":scope > .wr-par > :not(.wr-beat)").forEach(() => problems.push("stray element in a paragraph"));
  root.querySelectorAll(":scope > .wr-par").forEach(par => {
    par.childNodes.forEach(node => {
      const text = node.nodeType === 3 ? (node as Text).data : "";
      if (text.replace(ZWSP_ALL, "")) problems.push("stray text in a paragraph: " + text);
    });
  });
  return problems;
}
