import type { openNativeSession } from "../../adapters/collab/native/session.ts";
import type { NativeWriterEdit } from "../../adapters/collab/native/session-edits.ts";
import type { DocumentView } from "../../application/session/document-session.ts";
import type { ReportPort } from "../../application/session/ports.ts";
import { orderedRange, pasteText } from "../../core/flow/flow.ts";
import type { FlowDoc, FlowOutcome, FlowPorts, FlowPos, FlowRange } from "../../core/flow/flow.ts";
import { cleanText } from "../../core/text/runs.ts";
import { hasFlowClipboardData } from "../../features/clipboard/flow-clip.ts";
import { writerNarration } from "./native-narration-surfaces.ts";
import { hasPastedWords, hasWordsBesidePictures, htmlWithEmojiText, pasteWriterText, PICTURE_NOT_ADDED_AFTER_SWITCH, readSharedWriterPaste } from "./native-shared-clipboard.ts";
import type { NativeEditorRecords } from "./native-shared-records.ts";
import { notices } from "./ports/effects.ts";
import { writerControls } from "./writer.ts";

type Pictures = NonNullable<NativeWriterEdit["pastedPictures"]>;

interface WriterPastePorts {
  readonly native: Pick<ReturnType<typeof openNativeSession>, "document" | "hasBeatMarker" | "isClosingOrClosed" | "revision">;
  readonly preparePictures: NativeEditorRecords["preparePictures"] | undefined;
  readonly plainText: (data: DataTransfer) => string;
  readonly applyFlow: (range: FlowRange, operation: (doc: FlowDoc, ports: FlowPorts, shown: DocumentView) => FlowOutcome,
    beforeWrite?: (doc: DocumentView) => void, pictures?: Pictures) => boolean | undefined;
  readonly addPictures: (range: FlowRange, at: Extract<FlowPos, { kind: "beat" }>, pictures: Pictures, unreadable: string) => void;
  readonly cut: { readonly nonce: () => string | null; readonly spend: () => void };
  readonly waiting: () => boolean;
  readonly beforePress: () => void;
  readonly admissionRefusal: () => string | null;
  readonly settle: () => string | null;
  readonly paintIsCurrent: () => boolean;
  readonly active: () => boolean;
  readonly refuse: (reason: string) => void;
  readonly refuseStale: () => void;
  readonly report: ReportPort;
}

const STALE = "native-selection-stale";
const UNSUPPORTED = "native-input-unavailable";

export function createWriterPaste(ports: WriterPastePorts) {
  const { native, preparePictures, applyFlow, cut, refuse, refuseStale } = ports;

  function pasteHtml(range: FlowRange, plain: string, html: string, pictures?: Pictures): void {
    let spend = false;
    const applied = applyFlow(range, (doc, flow, shown) => {
      const { from } = orderedRange(doc, range), cell = from.kind === "beat" ? writerNarration.cell(from.rowId) : null;
      return pasteWriterText(shown, range, { html, plain }, cell, flow, cut.nonce(), () => { spend = true; });
    }, undefined, pictures);
    if (applied && spend) cut.spend();
  }

  async function pastePictures(range: FlowRange, plain: string, html: string): Promise<void> {
    if (ports.waiting()) { ports.beforePress(); return; }
    const refusal = ports.admissionRefusal();
    if (refusal) { refuse(refusal); return; }
    if (!preparePictures) { refuse(UNSUPPORTED); return; }
    if (ports.settle()) { refuseStale(); return; }
    const place = () => JSON.stringify([native.revision(), document.activeElement?.id, writerControls()?.writerFlowControl()?.selection()]);
    const before = place(), words = hasPastedWords(html, plain), prepared = await preparePictures([], html, !words);
    if (!prepared) return;
    if (!ports.active() || native.isClosingOrClosed()) { notices.show(PICTURE_NOT_ADDED_AFTER_SWITCH, "warn"); return; }
    if (place() !== before) { refuse(STALE); return; }
    if (words) { pasteHtml(range, plain, html, prepared.refs); return; }
    const { from } = orderedRange(native.document() as unknown as FlowDoc, range);
    if (prepared.refs.length && from.kind === "beat") ports.addPictures(range, from, prepared.refs, prepared.unreadable);
  }

  function paste(data: DataTransfer | null, range: FlowRange, spansBlocks: boolean): boolean {
    if (!data || data.files?.length && !hasWordsBesidePictures(data)) return false;
    const text = ports.plainText(data);
    const structured = hasFlowClipboardData(data);
    if (structured && !ports.paintIsCurrent()) { refuseStale(); return true; }
    const html = !structured && data.types.includes("text/html") ? htmlWithEmojiText(data.getData("text/html")) : "";
    const beats = range.anchor.kind === "beat" && range.head.kind === "beat";
    if (beats && /<img\b/i.test(html)) {
      void pastePictures(range, text, html).catch(error => { ports.report(error); refuse(UNSUPPORTED); });
      return true;
    }
    // why: a heading holds only words, so a copied link must give it the title and not the address in the plain text
    const linked = !beats && /<a\s/i.test(html) && !/<li[\s>]/i.test(html) && /https?:|mailto:/i.test(text);
    if (!structured && !spansBlocks && !linked && !text.includes("\n") && (cleanText(text) || !html || !beats)) return false;
    if (html) { pasteHtml(range, text, html); return true; }
    let commitPaste: (() => void) | undefined;
    const applied = applyFlow(range, (doc, flow, shown) => {
      if (structured) {
        const pasted = readSharedWriterPaste(shown, range, data, flow, save => { commitPaste = save; }, id => native.hasBeatMarker(id));
        if (pasted !== undefined) return pasted;
      }
      return cleanText(text) ? pasteText(doc, range, text.split(/\n+/).map(cleanText), flow) : { refused: UNSUPPORTED };
    });
    if (applied) commitPaste?.();
    return true;
  }

  return { paste };
}
