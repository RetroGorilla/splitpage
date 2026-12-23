export function mountStrayDropGuard(target: Window & typeof globalThis): void {
  function refuse(event: DragEvent): void {
    const data = event.dataTransfer;
    if (event.defaultPrevented || !data || !Array.from(data.types).includes("Files")) return;
    if (event.target instanceof target.HTMLInputElement && event.target.type === "file") return;
    // why: a file nobody takes would otherwise make the browser leave the app for that file
    event.preventDefault();
    if (event.type === "dragover") data.dropEffect = "none";
  }
  target.addEventListener("dragover", refuse);
  target.addEventListener("drop", refuse);
}
