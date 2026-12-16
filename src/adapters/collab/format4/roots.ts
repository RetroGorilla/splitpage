import type { Format4Doc, Format4Text, Format4Map, Format4Order } from "../native/format4-runtime.ts";

export const FORMAT4_VERSION = 4;

export interface Format4Roots {
  readonly meta: Format4Map<unknown>;
  readonly fields: Format4Map<unknown>;
  readonly order: Format4Order;
  readonly narration: Format4Map<Format4Text>;
  readonly visuals: Format4Map<Format4Text>;
  readonly headings: Format4Map<Format4Text>;
  readonly comments: Format4Map<Format4Map<unknown>>;
  readonly replies: Format4Map<Format4Map<unknown>>;
  readonly people: Format4Map<Format4Map<unknown>>;
  readonly tags: Format4Map<Format4Map<unknown>>;
  readonly tagKeys: Format4Map<string>;
  readonly shots: Format4Map<Format4Map<unknown>>;
  readonly packaging: Format4Map<Format4Map<unknown>>;
  readonly edited: Format4Map<unknown>;
}

// why: a root read before its constructor is declared can lose Yjs formatting state, so every root is declared first
export function declareFormat4Roots(doc: Format4Doc): Format4Roots {
  return Object.freeze({
    meta: doc.getMap<unknown>("meta"),
    fields: doc.getMap<unknown>("fields"),
    order: doc.getArray<string>("order"),
    narration: doc.getMap<Format4Text>("narration"),
    visuals: doc.getMap<Format4Text>("visuals"),
    headings: doc.getMap<Format4Text>("headings"),
    comments: doc.getMap<Format4Map<unknown>>("comments"),
    replies: doc.getMap<Format4Map<unknown>>("replies"),
    people: doc.getMap<Format4Map<unknown>>("people"),
    tags: doc.getMap<Format4Map<unknown>>("tags"),
    tagKeys: doc.getMap<string>("tagKeys"),
    shots: doc.getMap<Format4Map<unknown>>("shots"),
    packaging: doc.getMap<Format4Map<unknown>>("packaging"),
    edited: doc.getMap<unknown>("edited"),
  });
}
