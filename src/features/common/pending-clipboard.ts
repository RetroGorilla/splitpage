export async function writePendingText(text: Promise<string>, clipboard: Clipboard = navigator.clipboard): Promise<void> {
  if (typeof ClipboardItem !== "function" || typeof clipboard.write !== "function") {
    await clipboard.writeText(await text);
    return;
  }
  // why: WebKit allows a clipboard write only during the click, so it starts now and the text follows.
  const plain = text.then(value => new Blob([value], { type: "text/plain" }));
  plain.catch(() => {});
  await clipboard.write([new ClipboardItem({ "text/plain": plain })]);
}
