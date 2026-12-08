export function tidyClipboardHtml(body: Element): void {
  body.querySelectorAll("style, script, template, noscript, title, meta, link").forEach(el => el.remove());
  body.querySelectorAll<HTMLElement>("span[style]").forEach(span => {
    span.style.removeProperty("background");
    span.style.removeProperty("background-color");
  });
}
