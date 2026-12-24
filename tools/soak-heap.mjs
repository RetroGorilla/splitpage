import { readFileSync } from "node:fs";

function load(file) {
  const snap = JSON.parse(readFileSync(file, "utf8"));
  const { node_fields: nf, edge_fields: ef, node_types: [types], edge_types: [edgeTypes] } = snap.snapshot.meta;
  const { nodes, edges, strings } = snap;
  const N = nf.length, E = ef.length, count = nodes.length / N;
  const at = name => nf.indexOf(name);
  const first = new Int32Array(count + 1);
  for (let i = 0; i < count; i++) first[i + 1] = first[i] + nodes[i * N + at("edge_count")];
  const parent = new Int32Array(count).fill(-1), via = new Int32Array(count).fill(-1);
  parent[0] = 0;
  const queue = [0];
  for (let q = 0; q < queue.length; q++) {
    const from = queue[q];
    for (let e = first[from]; e < first[from + 1]; e++) {
      const kind = edgeTypes[edges[e * E + ef.indexOf("type")]];
      if (kind === "weak") continue;
      // why: V8 lists a WeakMap value under its table as well as its key, and only the key keeps it alive
      if (kind === "internal" && types[nodes[from * N + at("type")]] === "array" && strings[edges[e * E + 1]].includes("part of key")) continue;
      const to = edges[e * E + ef.indexOf("to_node")] / N;
      if (parent[to] === -1) { parent[to] = from; via[to] = e; queue.push(to); }
    }
  }
  const id = i => nodes[i * N + at("id")];
  const type = i => types[nodes[i * N + at("type")]];
  const name = i => strings[nodes[i * N + at("name")]];
  const size = i => nodes[i * N + at("self_size")];
  const detached = i => at("detachedness") >= 0 && nodes[i * N + at("detachedness")] === 2;
  const label = i => {
    const t = type(i);
    if (t === "string" || t === "concatenated string" || t === "sliced string") return "(string)";
    if (t === "code") return "(code)";
    return `${t === "native" ? "" : t + " "}${name(i).slice(0, 80)}`;
  };
  const edgeName = e => {
    const t = edgeTypes[edges[e * E]], n = edges[e * E + 1];
    return t === "element" || t === "hidden" ? `[${n}]` : strings[n].slice(0, 50);
  };
  const path = (i, depth = 40) => {
    const out = [];
    for (let at = i; at > 0 && out.length < depth; at = parent[at]) out.push(`${label(at)} <.${edgeName(via[at])}`);
    return out.join(" ");
  };
  return { count, id, type, name, size, detached, label, path, reachable: i => parent[i] !== -1 };
}

function totals(heap) {
  const map = new Map();
  for (let i = 0; i < heap.count; i++) {
    if (!heap.reachable(i)) continue;
    const key = (heap.detached(i) ? "DETACHED " : "") + heap.label(i);
    const row = map.get(key) ?? [0, 0, []];
    row[0]++;
    row[1] += heap.size(i);
    row[2].push(i);
    map.set(key, row);
  }
  return map;
}

const [before, after, want] = process.argv.slice(2);
const a = load(before), b = load(after), ta = totals(a), tb = totals(b);
const diff = [...new Set([...ta.keys(), ...tb.keys()])].map(key => ({ key,
  count: (tb.get(key)?.[0] ?? 0) - (ta.get(key)?.[0] ?? 0), bytes: (tb.get(key)?.[1] ?? 0) - (ta.get(key)?.[1] ?? 0) }));
console.log("by bytes");
for (const d of [...diff].sort((x, y) => y.bytes - x.bytes).slice(0, 30)) console.log(`${d.bytes}\t${d.count}\t${d.key}`);
console.log("detached now");
for (const [key, [count, bytes]] of [...tb].filter(([k]) => k.startsWith("DETACHED")).sort((x, y) => y[1][0] - x[1][0]).slice(0, 25))
  console.log(`${count}\t${(ta.get(key)?.[0] ?? 0)} before\t${bytes}\t${key}`);
if (want) {
  const rows = tb.get(want);
  let newest = 0;
  for (let i = 0; i < a.count; i++) newest = Math.max(newest, a.id(i));
  const made = (rows?.[2] ?? []).filter(i => b.id(i) > newest);
  console.log(`paths for ${want}: ${rows?.[0] ?? 0}, ${made.length} made since the first snapshot`);
  for (const i of [made[0], made[Math.floor(made.length / 4)], made[Math.floor(made.length / 2)]].filter(i => i !== undefined)) console.log("-- " + b.path(i));
}
