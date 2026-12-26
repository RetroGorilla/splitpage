import type { PackagingPorts } from "./ports.ts";

const DOWNLOAD_MS = 30_000;

export interface MarkupPictureTarget {
  readonly img: HTMLImageElement;
  readonly note: HTMLTextAreaElement;
  readonly loaded: () => void;
  readonly failed: (why: string) => void;
}

export function loadMarkupPicture(ports: Pick<PackagingPorts, "pictures" | "collaboration">, sha: string, into: MarkupPictureTarget): () => void {
  const { img, note } = into;
  let live = true;
  let stopWaiting = (): void => {};

  function unavailable(): void {
    into.failed("This thumbnail’s picture isn’t available here, so it can’t be marked up right now.");
  }

  function show(url: string): void {
    img.onload = function () {
      img.onload = img.onerror = null;
      if (!live) return;
      note.readOnly = false;
      into.loaded();
    };
    img.onerror = function () {
      img.onload = img.onerror = null;
      if (live) into.failed("This thumbnail’s picture couldn’t be opened for marking up.");
    };
    img.src = url;
  }

  function awaitDownload(): void {
    const shared = ports.collaboration.snapshot();
    if (!shared.active || shared.refusal) { unavailable(); return; }
    const timer = setTimeout(unavailable, DOWNLOAD_MS);
    const off = ports.pictures.onArrived(function () {
      const url = ports.pictures.urlFor(sha);
      if (!url) return;
      stopWaiting();
      show(url);
    });
    stopWaiting = function () {
      stopWaiting = () => {};
      clearTimeout(timer);
      off();
    };
  }

  // why: Done cannot save until the image loads, and a timeout or image error closes the window.
  note.readOnly = true;
  ports.pictures.ensureBytes([sha]).then(function () {
    if (!live) return;
    const url = ports.pictures.urlFor(sha);
    if (url) show(url);
    else awaitDownload();
  });

  return function () {
    live = false;
    stopWaiting();
    img.onload = img.onerror = null;
  };
}
