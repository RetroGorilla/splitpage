import { performance } from "node:perf_hooks";
import { clearInterval, setInterval } from "node:timers";
import { HocuspocusProvider } from "@hocuspocus/provider";
import * as Y from "yjs";
import { openFormat4LiveSession } from "../../../../src/adapters/collab/format4/live-session.ts";

export function openMovingPresencePeer(url) {
  const document = new Y.Doc({ gc: false });
  const provider = new HocuspocusProvider({ url, name: "presence", token: "presence-test", document });
  const beats = ["r1", "r150", "r2", "r299"];
  let session = null;
  let moves = 0;
  let carets = 0;
  let movesNearEdits = 0;
  let lastEdit = -Infinity;
  document.on("update", () => { lastEdit = performance.now(); });
  function script() {
    if (!session && document.getMap("meta").get("format") === 4) {
      session = openFormat4LiveSession({ kind: "loaded", doc: document }, { actor: "Moving Editor", sanitize: value => String(value ?? "") });
    }
    return session;
  }
  function caretNear(beat, step) {
    const length = script()?.readRow(beat)?.audioText.length;
    if (length === undefined) return null;
    const point = (offset, assoc) => session.presencePoint(beat, "audioText", offset, assoc);
    const head = Math.max(0, length - (step % 3));
    const anchor = step % 2 ? Math.max(0, head - 4) : head;
    return { anchor: point(anchor, 0), head: point(head, anchor === head ? 0 : -1) };
  }
  const movement = setInterval(() => {
    if (performance.now() - lastEdit < 200) movesNearEdits++;
    const beat = beats[moves % beats.length];
    const caret = caretNear(beat, moves++);
    if (caret) carets++;
    provider.setAwarenessField("splitpagePresence", {
      name: "Moving Editor", color: "#EF958E", view: "split", beat, side: "audioText", caret
    });
  }, 320);
  return {
    counts: () => ({ moves, movesNearEdits, carets }),
    received: text => ["r1", "r2"].every(id => script()?.readRow(id)?.audioText.includes(text)),
    close() {
      clearInterval(movement);
      provider.destroy();
      if (session) session.close();
      else document.destroy();
    }
  };
}
