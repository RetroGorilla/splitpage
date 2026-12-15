import { NATIVE_JOIN, SPLIT_FROM, SPLIT_SOURCE, nativeJoinOf } from "./join-separators.ts";
import { nativeWellFormed } from "./values.ts";

export const VISUAL_PREFIX = "visualPrefix";

export interface NativeVisualPrefix {
  readonly owner: string;
  readonly last: string;
  readonly root: string;
  readonly kind: "start" | "cut" | "part";
}

export interface NativeRejoinedPrefix {
  readonly root: string;
  readonly cut: string;
  readonly last: string;
}

interface VisualRoots {
  readonly beats: { readonly get: (id: string) => Pick<ReadonlyMap<string, unknown>, "get" | "has"> | undefined };
}

interface Positioned {
  readonly block: { readonly kind: "b" | "h"; readonly id: string };
  readonly index: number;
  readonly rank: string;
}

export function visualPrefixOf(value: unknown): NativeVisualPrefix | null {
  if (!value || typeof value !== "object") return null;
  const { owner, last, root, kind } = value as Record<string, unknown>;
  if (!nativeWellFormed(owner) || !nativeWellFormed(last) || !nativeWellFormed(root) ||
      (kind !== "start" && kind !== "cut" && kind !== "part")) return null;
  return { owner, last, root, kind };
}

type Chain<T> = [T, ...T[]];

function cutStillFollows(roots: VisualRoots, cut: string, last: string) {
  const record = roots.beats.get(cut);
  // why: Unjoin separates the rows but leaves them in order. A new join can give the cut a different predecessor.
  return record && (!record.has(NATIVE_JOIN) || nativeJoinOf(record)?.into === last);
}

function joinedChains<T extends Positioned>(roots: VisualRoots, parts: T[], survivingOnly: boolean) {
  const byId = new Map(parts.map(row => [row.block.id, row]));
  const next = new Map<T, T>(), heads = new Set(parts);
  for (const part of parts) {
    const record = roots.beats.get(part.block.id), join = nativeJoinOf(record);
    if (!join || survivingOnly && !join.tailOf && visualPrefixOf(record?.get(VISUAL_PREFIX))?.kind !== "part") continue;
    const previous = byId.get(join.into);
    if (!previous) continue;
    if (next.has(previous)) return null;
    next.set(previous, part);
    heads.delete(part);
  }
  const chains = new Map<T, Chain<T>>();
  for (const head of heads) {
    const chain: Chain<T> = [head];
    chains.set(head, chain);
    for (let part = next.get(head); part; part = next.get(part)) {
      chain.push(part);
      chains.set(part, chain);
    }
  }
  return chains.size === parts.length ? chains : null;
}

function orderSurvivingParts<T extends Positioned>(roots: VisualRoots, parts: T[]): T[] {
  const chains = joinedChains(roots, parts, true);
  if (!chains) return parts;
  // why: after the original Visual is removed, the last part of each surviving row still locates its suffix.
  const ordered = new Set<T[]>();
  for (const part of parts) {
    const chain = chains.get(part);
    if (!chain) return parts;
    ordered.delete(chain);
    ordered.add(chain);
  }
  return Array.from(ordered).flat();
}

interface DividedVisual<T> {
  readonly root: string;
  readonly owner: string;
  readonly into: string;
  readonly members: Set<T>;
  readonly split: boolean;
}

function previousPrefix(roots: VisualRoots, prefix: NativeVisualPrefix) {
  const previous = visualPrefixOf(roots.beats.get(prefix.last)?.get(VISUAL_PREFIX));
  return previous?.owner === prefix.owner ? previous.root : null;
}

function placeDividedChains<T extends Positioned>(roots: VisualRoots, chains: Set<Chain<T>>,
  root: string, split: boolean, order: Map<T, number>, ranked: readonly T[], placed: Map<T, T[]>) {
  const byMember = new Map<string, Chain<T>>(), anchors = new Map<Chain<T>, T>();
  const byHead = (id: string) => {
    const chain = byMember.get(id);
    return chain?.[0].block.id === id ? chain : undefined;
  };
  const index = (row: T) => order.get(row) ?? -1;
  // why: a rejoin starts at its earliest ranked member. A split tail ends at the boundary it inherited.
  // Moving either row must not rewrite its sibling's ranks, since a peer can be moving that sibling too.
  for (const chain of chains) {
    const head = chain[0];
    for (const member of chain) byMember.set(member.block.id, chain);
    const at = !split ? head : head.block.id === root
      ? chain.reduce((a, b) => index(a) < index(b) ? a : b)
      : chain.at(-1) ?? head;
    anchors.set(chain, at);
  }
  const parent = byHead(root);
  let onlySplit: Chain<T> | undefined;
  if (parent && split) {
    const ranks = new Set(parent.map(row => row.rank));
    const siblings = [...chains].filter(([head]) => ranks.has(head.rank) && roots.beats.get(head.block.id)?.get(SPLIT_FROM) === root);
    if (siblings.length === 1) onlySplit = siblings[0];
    if (siblings.length > 1) {
      // why: splitting the upper row again can put its new tail before an older tail in the same rank.
      const origin = new Map<Chain<T>, number>();
      // why: a later Visual can leave a marker between the original source and a tail that already existed.
      const sources = [...parent.entries()].filter(([, row]) =>
        roots.beats.get(row.block.id)?.get(SPLIT_FROM) !== root &&
        visualPrefixOf(roots.beats.get(row.block.id)?.get(VISUAL_PREFIX))?.owner !== root);
      for (const chain of siblings) {
        let nearest = -1;
        for (const [i, row] of sources) if (row.index < chain[0].index && row.index > nearest) {
          nearest = row.index;
          origin.set(chain, i);
        }
      }
      const slots = siblings.map(chain => anchors.get(chain) ?? chain[0]).sort((a, b) => index(a) - index(b));
      siblings.sort((a, b) => (origin.get(a) ?? -1) - (origin.get(b) ?? -1) || a[0].index - b[0].index);
      const prefix = visualPrefixOf(roots.beats.get(root)?.get(VISUAL_PREFIX));
      if (prefix?.kind === "start") {
        // why: a peer who split the prefix before seeing the rejoin left its tail below the whole rejoined row.
        // A split made after the rejoin carries the original owner with it.
        const seam = parent.findIndex(row => row.block.id === prefix.owner);
        const suffix = siblings.findIndex(chain => (origin.get(chain) ?? -1) >= seam);
        const carried = siblings.findLastIndex((chain, index) => {
          const sources: unknown = roots.beats.get(chain[0].block.id)?.get(SPLIT_SOURCE);
          if (!Array.isArray(sources)) return false;
          if (sources.includes(prefix.owner)) return true;
          // why: a selection ending at the rejoined cut can carry its marker instead of the owner.
          // Only a split above the suffix can prove that it already included the rejoin.
          return index < suffix && sources.some(id => {
            const marker = typeof id === "string" && visualPrefixOf(roots.beats.get(id)?.get(VISUAL_PREFIX));
            return marker && marker.kind === "cut" && marker.root === root && marker.owner === prefix.owner;
          });
        });
        if (suffix > carried + 1) siblings.push(...siblings.splice(carried + 1, suffix - carried - 1));
      }
      siblings.forEach((chain, i) => anchors.set(chain, slots[i] ?? chain[0]));
    }
  }
  // why: a nested split starts beside its source but the source's last member can sort below the split.
  // Preserve the source order only while the cut still directly follows a member at its inherited rank.
  const followed = new Map<Chain<T>, Chain<T>[]>();
  if (split) for (const [chain, at] of anchors) {
    const record = roots.beats.get(chain[0].block.id);
    const from = record?.get(SPLIT_FROM), sources = record?.get(SPLIT_SOURCE);
    if (typeof from !== "string" || from === root || !Array.isArray(sources)) continue;
    const owner = byMember.get(from), end = owner && anchors.get(owner);
    if (!owner || !end || owner.at(-1) !== end || index(end) <= index(at) ||
        !owner.some(part => part.rank === chain[0].rank && index(part) + 1 === index(chain[0]))) continue;
    // why: a join above the split changes the head. The original source must still sit beside
    // the split and its own tail must be one of the inherited boundaries.
    if (owner[0].block.id !== from && (ranked[index(chain[0]) - 1]?.block.id !== from ||
        !sources.includes(end.block.id) || nativeJoinOf(roots.beats.get(end.block.id))?.into !== from)) continue;
    if ([...anchors].some(([other, slot]) => index(slot) > index(at) && index(slot) < index(end) &&
        roots.beats.get(other[0].block.id)?.get(SPLIT_FROM) !== from)) {
      const after = followed.get(owner) ?? [];
      after.push(chain);
      followed.set(owner, after);
      anchors.delete(chain);
      continue;
    }
    anchors.set(chain, end);
    anchors.set(owner, at);
  }
  // why: a new cut in a rejoined prefix can carry empty members below an older cut of the owner.
  // Keep the new words at their own boundary while the two cuts are still adjacent at that rank.
  if (split && parent) {
    const prefix = visualPrefixOf(roots.beats.get(root)?.get(VISUAL_PREFIX));
    if (prefix?.kind === "start" && parent.some(row => row.block.id === prefix.owner)) {
      for (const chain of chains) {
        const head = chain[0];
        if (chain.length === 1 || head.rank !== parent[0].rank || roots.beats.get(head.block.id)?.get(SPLIT_FROM) !== root) continue;
        const next = ranked[index(head) + 1];
        if (next?.rank === head.rank && roots.beats.get(next.block.id)?.get(SPLIT_FROM) === prefix.owner) anchors.set(chain, head);
      }
    }
  }
  for (const [chain, at] of anchors) {
    const after = followed.get(chain);
    placed.set(at, after ? chain.concat(...after) : chain);
  }
  // why: after a peer undoes an overlapping assignment, a split can remain attached to the last
  // member of the rejoin while an unrelated Visual sorts between that member and the head.
  if (parent && onlySplit) {
    const end = parent.at(-1), at = anchors.get(parent), tail = anchors.get(onlySplit);
    const sources: unknown = roots.beats.get(onlySplit[0].block.id)?.get(SPLIT_SOURCE);
    if (end && at && tail && tail !== at && tail.rank === end.rank && ranked[index(end) + 1] === tail &&
        Array.isArray(sources) && sources.includes(end.block.id)) {
      placed.delete(tail);
      placed.set(at, parent.concat(onlySplit));
    }
  }
  for (const [chain, at] of anchors) {
    const head = chain[0], prefix = visualPrefixOf(roots.beats.get(head.block.id)?.get(VISUAL_PREFIX));
    if (prefix?.kind !== "start") continue;
    // why: after a rejoin and split, the owner of an earlier Visual may be inside the upper row.
    const owner = byHead(prefix.owner) ??
      (split && parent !== chain && parent?.some(row => row.block.id === prefix.owner) ? parent : undefined);
    const target = owner && anchors.get(owner);
    if (!owner || !target || !owner.some(row => row.rank === head.rank)) continue;
    if (head.rank < owner[0].rank) {
      // why: the second Visual can rejoin the owner at a later rank while the first still precedes both.
      const later = visualPrefixOf(roots.beats.get(owner[0].block.id)?.get(VISUAL_PREFIX));
      if (!later || previousPrefix(roots, later) !== head.block.id) continue;
    }
    let before = placed.get(at);
    const after = placed.get(target);
    if (!before || !after || target === at) continue;
    // why: a split inside a nested Visual can still be beside its last member at the inherited rank.
    const next = ranked[index(at) + 1];
    if (split && at === chain.at(-1) && next !== target &&
        next?.rank === head.rank && roots.beats.get(next.block.id)?.get(SPLIT_FROM) === head.block.id) {
      const tail = placed.get(next);
      if (tail?.includes(next)) {
        before = before.concat(tail);
        placed.delete(next);
      }
    }
    // why: another assignment cuts the remainder after the previous Visual, even when its marker sorts first.
    // why: a selection inside a rejoined Visual starts after that Visual's own predecessor.
    const outer = visualPrefixOf(roots.beats.get(prefix.owner)?.get(VISUAL_PREFIX));
    const previous = previousPrefix(roots, prefix) ?? (outer?.kind === "start" ? previousPrefix(roots, outer) : null);
    const last = previous && byHead(previous)?.at(-1);
    const slot = last ? after.indexOf(last) + 1 : 0;
    placed.set(target, slot ? after.slice(0, slot).concat(before, after.slice(slot)) : before.concat(after));
    placed.delete(at);
    anchors.set(chain, target);
  }
}

function dividedRejoin<T extends Positioned>(roots: VisualRoots, chains: Set<Chain<T>>) {
  // why: Enter creates one split and a selection creates at most two. More siblings may be independent peer edits.
  if (chains.size < 2 || chains.size > 3) return;
  const parts = [...chains], record = ([head]: Chain<T>) => roots.beats.get(head.block.id);
  const parent = parts.find(chain => !record(chain)?.has(SPLIT_FROM));
  if (!parent || parts.some(chain => chain.some(row => row.rank !== parent[0].rank))) return;
  const children = parts.filter(chain => chain !== parent);
  if (children.some(chain => record(chain)?.get(SPLIT_FROM) !== parent[0].block.id)) return;
  if (children.length === 2) {
    const pieces = splitPieces(roots, parent, children);
    if (pieces) return parent.concat(pieces);
  }
  // why: a split marker can precede its own head in storage. The original rejoined row gives the
  // source order when both boundaries carry a member, otherwise the heads retain their marker order.
  const source = (chain: Chain<T>) => {
    const ids: unknown = record(chain)?.get(SPLIT_SOURCE);
    return Array.isArray(ids) ? parent.findIndex(row => ids.includes(row.block.id)) : -1;
  };
  children.sort((a, b) => {
    const left = source(a), right = source(b);
    return left >= 0 && right >= 0 && left !== right ? left - right : a[0].index - b[0].index;
  });
  return parent.concat(...children);
}

function splitPieces<T extends Positioned>(roots: VisualRoots, parent: Chain<T>, children: Chain<T>[]) {
  // why: concurrent cuts can both carry the same suffix. Its words follow the later caret even
  // when Yjs places them on the earlier writer's marker. Each original member has its own marker order.
  const order = new Map<T, number>(), positions = new Map(parent.map((row, i) => [row.block.id, i]));
  for (const chain of children) {
    const head = chain[0], sources: unknown = roots.beats.get(head.block.id)?.get(SPLIT_SOURCE) ?? [];
    if (!Array.isArray(sources) || sources.length !== chain.length - 1) return;
    let previous: T | undefined;
    for (const [i, member] of parent.entries()) {
      if (member.index < head.index && (!previous || member.index > previous.index)) {
        previous = member;
        order.set(head, i);
      }
    }
    if (!previous) return;
    for (const [i, tail] of chain.slice(1).entries()) {
      const id: unknown = sources[i];
      const source = typeof id === "string" ? positions.get(id) : undefined;
      if (source === undefined || nativeJoinOf(roots.beats.get(tail.block.id))?.tailOf !== parent[0].block.id) return;
      order.set(tail, source);
    }
  }
  return children.flat().sort((a, b) => (order.get(a) ?? 0) - (order.get(b) ?? 0) || a.index - b.index);
}

function assembleAdjacentChains<T extends Positioned>(rows: T[], positions: Map<T, number>,
  chains: Map<T, Chain<T>>, shared?: VisualRoots) {
  for (const part of chains.keys()) {
    const at = positions.get(part);
    if (at === undefined) continue;
    const previous = rows[at - 1];
    if (previous && chains.has(previous)) continue;
    const ordered: T[] = [];
    const seen = shared ? new Set<Chain<T>>() : null;
    let end = at;
    for (; end < rows.length; end++) {
      const row = rows[end], chain = row && chains.get(row);
      if (!chain) break;
      // why: nested rejoins can share a member before either head. A split below it must stay below both.
      if (seen ? seen.has(chain) : chain[0] !== row) continue;
      seen?.add(chain);
      // why: two rejoins can put a shared marker before the next Visual. Its cut still follows the
      // last member of the remainder, so the new prefix belongs above that whole chain.
      const last = shared && ordered.at(-1), prior = last && chains.get(last);
      if (shared && prior && prior[0].rank === chain[0].rank) {
        const prefix = visualPrefixOf(shared.beats.get(chain[0].block.id)?.get(VISUAL_PREFIX));
        if (prefix?.kind === "start" && prefix.owner === prior[0].block.id && prior.some(member => {
          const record = shared.beats.get(member.block.id), cut = visualPrefixOf(record?.get(VISUAL_PREFIX));
          return cut?.kind === "cut" && cut.root === prefix.root && nativeJoinOf(record)?.into === prefix.last;
        })) {
          ordered.splice(ordered.length - prior.length, 0, ...chain);
          continue;
        }
      }
      for (const member of chain) ordered.push(member);
    }
    // why: a move can interrupt a stored join. Only assemble whole chains inside the same uninterrupted run.
    if (ordered.length !== end - at || ordered.some(member => {
      const index = positions.get(member);
      return index === undefined || index < at || index >= end;
    })) continue;
    const divided = shared && seen && dividedRejoin(shared, seen);
    (divided || ordered).forEach((row, i) => {
      rows[at + i] = row;
      positions.set(row, at + i);
    });
  }
}

function movedOwnerChains<T extends Positioned>(roots: VisualRoots, parent: Chain<T>, chains: Set<Chain<T>>) {
  const head = parent[0];
  const above = parent.some(row => row.rank < head.rank);
  if (!above && (head.rank !== parent.at(-1)?.rank || !parent.some(row => row.rank > head.rank))) return null;
  const ranks = new Set(parent.map(row => row.rank)), inherited = new Set<Chain<T>>([parent]);
  for (const chain of chains) {
    if (chain === parent) continue;
    const start = chain[0], record = roots.beats.get(start.block.id);
    if (record?.get(SPLIT_FROM) !== head.block.id) {
      if (above && start.rank < head.rank && visualPrefixOf(record?.get(VISUAL_PREFIX))?.kind === "start") continue;
      return null;
    }
    if (start.rank === head.rank || ranks.has(start.rank) && (above || Array.isArray(record.get(SPLIT_SOURCE)))) {
      inherited.add(chain);
    }
  }
  return inherited;
}

function orderDividedRows<T extends Positioned>(roots: VisualRoots, ranked: readonly T[], rows: T[],
  divided: DividedVisual<T>[], parents: Map<T, string>, beats: Map<string, T>, joinedAfter: ReadonlyMap<string, string>): T[] {
  if (!divided.length) return rows;
  const byParent = new Map<string, T[]>();
  for (const [row, parent] of parents) {
    const children = byParent.get(parent) ?? [];
    children.push(row);
    byParent.set(parent, children);
  }
  const positions = new Map(rows.map((row, i) => [row, i]));
  const order = new Map(ranked.map((row, i) => [row, i]));
  const placed = new Map<T, T[]>(), grouped = new Set<T>();
  const attached = new Map<T, T[]>();
  const candidates = divided.filter(({ root, split }) => split || byParent.has(root));
  const claimed = new Map<T, DividedVisual<T>>(), shared = new Set<DividedVisual<T>>();
  for (const group of candidates) {
    for (const member of group.members) {
      const previous = claimed.get(member);
      if (previous) {
        shared.add(previous);
        shared.add(group);
      } else claimed.set(member, group);
      for (const child of byParent.get(member.block.id) ?? []) {
        // why: a previous Visual on the same words may now belong to a different joined row.
        // Grouping it with this rejoin can put a later selection above the words it follows.
        if (member.block.id === group.owner && child.block.id !== group.root) {
          const record = roots.beats.get(child.block.id), link = nativeJoinOf(record);
          const prior = link && beats.get(link.into);
          if (prior && !group.members.has(prior) && rows[(positions.get(child) ?? 0) - 1] === prior &&
              visualPrefixOf(record?.get(VISUAL_PREFIX))?.kind === "start") continue;
        }
        group.members.add(child);
      }
    }
  }
  for (const group of candidates) {
    const { root, members, split } = group;
    const parts = [...members];
    // why: a move can interrupt a concurrent rejoin or put the entire prefix below its former owner.
    // Splitting the owner must not pull it back across the intervening rows.
    const upper = beats.get(group.into), owner = beats.get(group.owner);
    if (split && upper && owner && upper.rank !== owner.rank) {
      const from = positions.get(upper), to = positions.get(owner);
      if (from !== undefined && to !== undefined) {
        // why: splitting the Visual adds tied siblings above the interruption without reconnecting the owner.
        let next = from + 1;
        while (next < to) {
          const sibling = rows[next];
          if (!sibling || sibling.rank !== upper.rank || parents.get(sibling) !== root) break;
          next++;
        }
        if (next < to && rows.slice(next, to).every(row => !members.has(row))) continue;
        if (to < from && upper.rank > owner.rank && parts.every(row =>
          row.rank <= upper.rank && roots.beats.get(row.block.id)?.get(SPLIT_FROM) !== root)) continue;
      }
    }
    // why: after a move, a Visual can carry words at a separate rank. Following the stored link back to
    // the remainder would move those words into a different row when the remainder is joined again.
    if (joinedAfter.size && parts.some(row => {
      const id = row.block.id, previous = joinedAfter.get(id);
      const above = rows[(positions.get(row) ?? 0) - 1];
      if (!previous || above?.block.id !== previous || above.rank === row.rank) return false;
      const record = roots.beats.get(id), prefix = visualPrefixOf(record?.get(VISUAL_PREFIX));
      if (prefix?.kind !== "part" || prefix.root !== previous) return false;
      const into = nativeJoinOf(record)?.into;
      const prior = into && visualPrefixOf(roots.beats.get(into)?.get(VISUAL_PREFIX));
      return !!prior && prior.root === prefix.root && prior.kind === "cut";
    })) continue;
    // why: after a peer undoes a join, later moves can separate two of its tails. A rejoin above
    // them must not pull the earlier tail past an unrelated row and restore the old link.
    if (split && upper && owner && upper.rank === owner.rank && parts.some(part => {
      const link = nativeJoinOf(roots.beats.get(part.block.id));
      if (link?.tailOf !== group.owner || part.rank === owner.rank) return false;
      const previous = beats.get(link.into);
      if (!previous || previous.rank === owner.rank || previous.rank === part.rank) return false;
      const a = positions.get(previous), b = positions.get(part);
      return a !== undefined && b !== undefined && a + 1 < b && rows.slice(a + 1, b).some(row => !members.has(row));
    })) continue;
    const chains = joinedChains(roots, parts, false);
    if (!chains) continue;
    // why: a nested rejoin can share members with another Visual or continue beyond this group.
    // Moving the group back to its original ranks can split that join or put a later assignment below its owner.
    if (shared.has(group) || parts.some(row => {
      const at = positions.get(row), below = at === undefined ? undefined : rows[at + 1];
      if (at === undefined || !below || members.has(below) || below.block.kind !== "b") return false;
      // why: a blank between siblings at the same rank must stay there when a rejoin gathers their tails.
      const next = rows[at + 2];
      if (next && members.has(next) && row.rank === below.rank && next.rank === row.rank &&
          Array.isArray(roots.beats.get(below.block.id)?.get(SPLIT_SOURCE))) return true;
      if (nativeJoinOf(roots.beats.get(below.block.id))?.into !== row.block.id) return false;
      // why: a join below the last split leaves its boundary intact when both orders end at the same row.
      return at !== order.get(row) || ranked[at + 1] !== below || chains.get(row)?.at(-1) !== row ||
        parts.some(part => (order.get(part) ?? at) > at || (positions.get(part) ?? at) > at);
    })) {
      assembleAdjacentChains(rows, positions, chains, shared.has(group) ? roots : undefined);
      continue;
    }
    const unique = new Set(chains.values());
    const head = beats.get(root), parent = head && chains.get(head);
    // why: a Visual start already joined into an immediately preceding chain must not swap past its owner.
    if (parts.some(row => {
      const record = roots.beats.get(row.block.id), prefix = visualPrefixOf(record?.get(VISUAL_PREFIX));
      const link = prefix?.kind === "start" && nativeJoinOf(record), into = link && beats.get(link.into);
      const target = into && chains.get(into), own = prefix && beats.get(prefix.owner);
      const start = target ? positions.get(target[0]) : undefined;
      return !!target && !!own && start !== undefined && target[0] !== row && target !== chains.get(own) &&
        target.every((member, i) => positions.get(member) === start + i) &&
        positions.get(own) === start + target.length;
    })) continue;
    const inherited = split && parent && parent[0] === head && movedOwnerChains(roots, parent, unique);
    if (inherited && head) {
      // why: a peer can move the owner above the Visual or below its cut. Splitting must not scatter its
      // inherited tails around unrelated neighbours. Independently moved tails keep their own positions.
      const slots = new Map<T, T[]>();
      placeDividedChains(roots, inherited, root, split, order, ranked, slots);
      const together = [...slots.keys()].sort((a, b) => (order.get(a) ?? -1) - (order.get(b) ?? -1))
        .flatMap(slot => slots.get(slot) ?? []);
      for (const row of together) attached.set(row, []);
      attached.set(head, together);
      continue;
    }
    if (!split && ![...unique].some(chain => {
      const head = chain[0], prefix = visualPrefixOf(roots.beats.get(head.block.id)?.get(VISUAL_PREFIX));
      const previous = prefix?.kind === "start" && previousPrefix(roots, prefix);
      const sibling = previous && beats.get(previous), start = positions.get(head) ?? -1;
      return sibling && members.has(sibling) && (positions.get(sibling) ?? -1) > start ||
        chain.some((row, i) => positions.get(row) !== start + i);
    })) continue;
    // why: another Visual can shift an entire run past its original rank. Reusing those slots would
    // interrupt the earlier remainder, even though this run still holds every member of the split.
    if (split && head && parent?.[0] === head && parts.every(row => row.rank === head.rank)) {
      const start = parts.reduce((min, row) => Math.min(min, positions.get(row) ?? min), rows.length);
      if (parts.some(row => (order.get(row) ?? start) < start) &&
          rows.slice(start, start + parts.length).every(row => members.has(row))) {
        assembleAdjacentChains(rows, positions, chains);
        continue;
      }
    }
    placeDividedChains(roots, unique, root, split, order, ranked, placed);
    for (const row of parts) grouped.add(row);
  }
  if (attached.size) rows = rows.flatMap(row => attached.get(row) ?? [row]);
  if (!grouped.size) return rows;
  // why: another Visual can move its cut past this entire run. Reorder the run in its visible position
  // so the next unrelated row does not fill the slot the cut used to occupy.
  const first = rows.findIndex(row => grouped.has(row)), start = ranked.findIndex(row => grouped.has(row));
  if (first !== start && rows.slice(first, first + grouped.size).every(row => grouped.has(row))) {
    const run = ranked.slice(start, start + grouped.size);
    if (run.every(row => grouped.has(row))) {
      const ordered = run.flatMap(row => placed.get(row) ?? []);
      if (ordered.length === grouped.size) return rows.slice(0, first).concat(ordered, rows.slice(first + grouped.size));
    }
  }
  const others = rows.filter(row => !grouped.has(row)), result: T[] = [];
  let next = 0;
  for (const row of ranked) {
    const chain = placed.get(row);
    if (chain) for (const member of chain) result.push(member);
    if (grouped.has(row)) continue;
    const other = others[next++], previous = others[next - 2];
    if (!other) return rows;
    // why: a second Visual may have already brought two unrelated members together across this rank.
    if (previous && result.at(-1) !== previous && (attached.has(other) && !attached.get(other)?.length ||
        positions.get(other) === (positions.get(previous) ?? -1) + 1 &&
        other.block.kind === "b" && nativeJoinOf(roots.beats.get(other.block.id)))) return rows;
    result.push(other);
  }
  return result;
}

interface SplitSource<T> {
  readonly row: T;
  readonly source: string;
  readonly previous: string | undefined;
}

function splitSourceOrder<T extends Positioned>(roots: VisualRoots, splits: SplitSource<T>[], parents: Map<T, string>, beats: Map<string, T>) {
  if (!splits.length) return splits;
  const pending = new Map<string, SplitSource<T>[]>();
  for (const split of splits) {
    const id = split.row.block.id, group = pending.get(id) ?? [];
    group.push(split);
    pending.set(id, group);
  }
  // why: moving one cut away can strand the original empty members below a sibling that still divides
  // the same row. Resolve the sibling's own sources first so a peer's rejoin keeps its reading order.
  const attached = new Map<string, T>();
  for (const [row, owner] of parents) {
    const head = beats.get(owner);
    if (!head || head.rank !== row.rank || attached.has(owner)) continue;
    const record = roots.beats.get(row.block.id);
    if (record?.get(SPLIT_FROM) === owner && !nativeJoinOf(record)) attached.set(owner, row);
  }
  for (const split of splits) {
    const owner = parents.get(split.row), sibling = owner && attached.get(owner);
    if (!sibling || sibling.rank === split.row.rank || roots.beats.get(split.row.block.id)?.get(SPLIT_FROM) !== owner) continue;
    // why: when the lower split is joined to its own source, carrying that source up to a new
    // sibling would detach the lower separator.
    const source = beats.get(split.source);
    if (source && source.rank > sibling.rank && nativeJoinOf(roots.beats.get(split.row.block.id))?.into === split.source) continue;
    const id = sibling.block.id, group = pending.get(id) ?? [];
    group.push({ ...split, row: sibling });
    pending.set(id, group);
  }
  // why: a new cut can sort above the older split it uses. Resolve that source first, visiting each
  // group once even for a deep history or a cycle of stored references.
  const ordered: SplitSource<T>[] = [], stack: SplitSource<T>[] = [];
  function schedule(id: string) {
    const group = pending.get(id);
    if (!group) return false;
    pending.delete(id);
    for (const split of group.reverse()) stack.push(split);
    return true;
  }
  for (const id of pending.keys()) {
    schedule(id);
    for (let next = stack.at(-1); next; next = stack.at(-1)) {
      if (schedule(next.source)) continue;
      ordered.push(next);
      stack.pop();
    }
  }
  return ordered;
}

function orderSplitTails<T extends Positioned>(roots: VisualRoots, rows: T[], splits: SplitSource<T>[],
  parents: Map<T, string>, beats: Map<string, T>) {
  let stored: Map<number, T> | undefined;
  for (const { row, source, previous } of splits) {
    if (!previous) continue;
    const left = beats.get(previous), right = beats.get(source);
    if (!left || !right || left.index <= right.index) continue;
    const record = roots.beats.get(source), prefix = visualPrefixOf(record?.get(VISUAL_PREFIX));
    const owner = roots.beats.get(row.block.id)?.get(SPLIT_FROM);
    if (prefix?.kind !== "part" || prefix.owner !== owner || !cutStillFollows(roots, source, previous) ||
        right.rank >= row.rank && record?.has("rank")) continue;
    const prior = roots.beats.get(left.block.id);
    if (visualPrefixOf(prior?.get(VISUAL_PREFIX))?.root !== prefix.root ||
        left.rank >= row.rank && prior?.has("rank")) continue;
    // why: moving the sources above the split leaves its tied tails in storage order. A later split
    // of the upper row can put another marker between each source and its original tail.
    const byIndex = stored ??= new Map(rows.map(item => [item.index, item]));
    const tail = (part: T) => {
      let index = part.index + 1, child = byIndex.get(index);
      while (child && child.rank < row.rank && parents.has(child)) child = byIndex.get(++index);
      return child && child.rank > row.rank && roots.beats.get(child.block.id)?.get(SPLIT_FROM) === owner ? child : undefined;
    };
    const first = tail(left), second = tail(right);
    if (!first || !second || first.rank !== second.rank) continue;
    const link = nativeJoinOf(roots.beats.get(second.block.id));
    if (link && (link.tailOf !== owner || link.into !== first.block.id)) continue;
    const from = rows.indexOf(second), to = rows.indexOf(first);
    if (from >= to) continue;
    // why: Undo of competing moves can leave the source and its preceding marker without a rank.
    // Never cross a separately ranked neighbour, and carry the next split with the words it divides.
    const endOfRun = (start: number, part: T) => {
      let end = start + 1;
      for (let item = rows[end]; item && item.rank === part.rank && item.index === part.index + end - start; item = rows[++end]) {
        if (!parents.has(item) || !roots.beats.get(item.block.id)?.has("rank")) break;
      }
      return end;
    };
    const gap = rows.slice(endOfRun(from, second), to);
    if (gap.some(item => item.rank !== first.rank || (item !== left && item.index + 1 !== left.index) ||
        !parents.has(item) || roots.beats.get(item.block.id)?.has("rank"))) continue;
    const end = endOfRun(to, first);
    rows.splice(from, 0, ...rows.splice(to, end - to));
  }
}

function placeEmptySplitTails<T extends Positioned>(roots: VisualRoots, rows: T[], parents: Map<T, string>,
  beats: Map<string, T>, empty: (id: string) => boolean) {
  // why: two splits can inherit the same source rank. An empty tail from the upper row can then
  // interrupt both the lower row's join and its own chain.
  for (let i = 1; i + 1 < rows.length; i++) {
    const previous = rows[i - 1], row = rows[i], next = rows[i + 1];
    if (!row || !previous || !next || !parents.has(row) ||
        !parents.has(previous) || !parents.has(next)) continue;
    if (row.rank < next.rank || row.rank !== next.rank && previous.rank !== next.rank) continue;
    const tail = nativeJoinOf(roots.beats.get(row.block.id));
    if (!tail?.tailOf || !empty(row.block.id)) continue;
    const prior = beats.get(tail.into);
    if (!prior || parents.get(prior) !== tail.tailOf) continue;
    if (row.rank !== next.rank) {
      // why: an empty tail can inherit the lower rank of a joined member while the peer's Visual
      // and its remainder share the upper rank. Only reconnect the two immediately adjacent pairs.
      if (prior !== rows[i - 2] || prior.rank !== next.rank) continue;
      const prefix = visualPrefixOf(roots.beats.get(previous.block.id)?.get(VISUAL_PREFIX));
      if (prefix?.kind === "start" && prefix.root === previous.block.id && prefix.owner === next.block.id &&
          beats.has(prefix.last)) rows.splice(i - 1, 0, ...rows.splice(i, 1));
      continue;
    }
    const sibling = roots.beats.get(next.block.id), link = nativeJoinOf(sibling);
    if (!link || link.tailOf === tail.tailOf) continue;
    if (!link.tailOf || parents.get(previous) !== link.tailOf || parents.get(next) !== link.tailOf) {
      const part = visualPrefixOf(sibling?.get(VISUAL_PREFIX));
      if (part?.kind !== "part" || !beats.has(part.owner) || !beats.has(part.last) ||
          part.root !== previous.block.id || link.into !== previous.block.id) continue;
    }
    const at = rows.indexOf(prior);
    if (at >= 0 && at < i - 1) rows.splice(at + 1, 0, ...rows.splice(i, 1));
  }
}

function keepEmptySourcesTogether(roots: VisualRoots, rows: Positioned[], joinedAfter: ReadonlyMap<string, string>,
  empty: (id: string) => boolean) {
  // why: two cuts for one Visual can strand the emptied end source below the first cut.
  // Keep a contiguous chain with its predecessor when the source still touches both sibling cuts.
  for (let i = 1; i + 2 < rows.length; i++) {
    const previous = rows[i - 1], row = rows[i];
    if (!row || !previous || row.rank !== previous.rank || row.block.kind !== "b" || previous.block.kind !== "b") continue;
    const record = roots.beats.get(row.block.id), parent = record?.get(SPLIT_FROM);
    if (!record || typeof parent !== "string" || nativeJoinOf(record)) continue;
    const first = rows[i + 1], link = first && nativeJoinOf(roots.beats.get(first.block.id));
    if (!first || link?.into !== previous.block.id || link.tailOf === parent ||
        joinedAfter.get(first.block.id) === row.block.id) continue;
    let prior = previous, j = i + 1;
    for (let part = rows[j]; part && part.block.kind === "b"; part = rows[++j]) {
      if (nativeJoinOf(roots.beats.get(part.block.id))?.into !== prior.block.id || !empty(part.block.id)) break;
      prior = part;
    }
    const next = rows[j];
    if (prior === previous || !next || next.block.kind !== "b" || prior.rank !== row.rank || next.rank !== row.rank) continue;
    const sibling = roots.beats.get(next.block.id);
    if (!sibling || sibling.get(SPLIT_FROM) !== parent || nativeJoinOf(sibling)) continue;
    const sources = record.get(SPLIT_SOURCE), later = sibling.get(SPLIT_SOURCE);
    if (previous.block.id !== parent && nativeJoinOf(roots.beats.get(previous.block.id))?.into !== parent &&
        !(Array.isArray(sources) && sources.includes(previous.block.id))) continue;
    if (Array.isArray(sources) && sources.includes(prior.block.id) ||
        Array.isArray(later) && later.includes(prior.block.id)) {
      rows.splice(j - 1, 0, ...rows.splice(i, 1));
    }
  }
}

function adjacentStartCut<T extends Positioned>(start: T, cut: T, ranked: readonly T[],
  parents: ReadonlyMap<T, string>, beats: ReadonlyMap<string, T>): boolean {
  if (cut.index === start.index + 1) return true;
  if (cut.index <= start.index) return false;
  const root = start.block.id;
  for (const row of ranked) {
    if (row.index <= start.index || row.index >= cut.index) continue;
    let current: T | undefined = row;
    const seen = new Set<T>();
    while (current && !seen.has(current)) {
      seen.add(current);
      const parent = parents.get(current);
      if (parent === root) break;
      current = parent ? beats.get(parent) : undefined;
    }
    if (!current || parents.get(current) !== root) return false;
  }
  return true;
}

export function orderVisualPrefixes<T extends Positioned>(roots: VisualRoots, ranked: readonly T[],
  empty: (id: string, prefix?: boolean) => boolean, endsJoin: (id: string, owner: string) => boolean) {
  const groups = new Map<string, { row: T; prefix: NativeVisualPrefix }[]>();
  const joinedAfter = new Map<string, string>(), beats = new Map<string, T>();
  const splits: SplitSource<T>[] = [];
  const parents = new Map<T, string>(), splitParents = new Set<string>();
  for (const row of ranked) {
    if (row.block.kind !== "b") continue;
    const id = row.block.id, record = roots.beats.get(id);
    beats.set(id, row);
    const sources: unknown = record?.get(SPLIT_SOURCE);
    let previous: string | undefined;
    if (Array.isArray(sources)) for (const source of sources) {
      if (typeof source !== "string") continue;
      splits.push({ row, source, previous });
      previous = source;
    }
    const prefix = visualPrefixOf(record?.get(VISUAL_PREFIX));
    const parent: unknown = record?.get(SPLIT_FROM);
    if (typeof parent === "string") {
      splitParents.add(parent);
      parents.set(row, parent);
    } else if (prefix) parents.set(row, prefix.owner);
    if (!prefix || prefix.kind === "start" && prefix.root !== id) continue;
    const key = JSON.stringify([prefix.owner, prefix.last]);
    const group = groups.get(key) ?? [];
    group.push({ row, prefix });
    groups.set(key, group);
  }
  const rows = ranked.slice();
  orderSplitTails(roots, rows, splits, parents, beats);
  // why: inserting a neighbour between a Visual and its remainder can advance the owner past its cut.
  // Keep the cut and subsequent edits at that rank with the owner, without writing ranks for a peer's rows.
  for (const group of groups.values()) {
    const start = group.find(({ prefix }) => prefix.kind === "start");
    const cut = group.find(({ prefix }) => prefix.kind === "cut");
    if (!start || !cut || start.prefix.root !== cut.prefix.root) continue;
    const { owner, last } = cut.prefix, first = beats.get(owner), tail = beats.get(last);
    const rank = first?.rank ?? roots.beats.get(owner)?.get("rank");
    if (!tail || typeof rank !== "string" || rank <= cut.row.rank || rank >= tail.rank) continue;
    // why: a moved Visual can sit just above its owner. Rejoining the cut to that Visual replaces
    // the link to the last member, but the cut still belongs in the same gap.
    const into = nativeJoinOf(roots.beats.get(cut.row.block.id))?.into;
    const adjacent = adjacentStartCut(start.row, cut.row, ranked, parents, beats);
    const paired = into === start.row.block.id && adjacent &&
      cut.row.rank < start.row.rank && start.row.rank < rank;
    if (!first) {
      // why: Enter can remove the blank owner below a reattached cut. Its stored rank still locates
      // the gap, but only the two surviving adjacent markers can establish the join.
      if (paired) {
        const at = rows.indexOf(cut.row), end = rows.indexOf(start.row);
        if (at < end) rows.splice(end, 0, ...rows.splice(at, 1));
      }
      continue;
    }
    const reattached = paired && rows[rows.indexOf(first) - 1] === start.row;
    if (start.row.rank !== cut.row.rank && (!adjacent ||
        start.row.rank <= cut.row.rank || start.row.rank > first.rank || into !== last && !reattached)) continue;
    if (!reattached && !cutStillFollows(roots, cut.row.block.id, last)) {
      // why: two writers can cut the same last member. Joining their remainders keeps both after that member.
      const previous = into && visualPrefixOf(roots.beats.get(into)?.get(VISUAL_PREFIX));
      if (!previous || previous.kind === "start" || previous.root === cut.prefix.root || previous.last !== last) continue;
    }
    const at = rows.indexOf(cut.row);
    let end = rows.indexOf(first);
    if (at >= end) continue;
    // why: Undo of competing moves can leave the Visual inheriting its owner's rank. Keep the cut
    // after both stored markers so the owner and the joined words it carries stay together.
    if (start.row.rank === first.rank) {
      if (first.index + 1 !== start.row.index || rows[end + 1] !== start.row) continue;
      end += 2;
    }
    let stop = at + 1;
    while (stop < end && rows[stop]?.rank === cut.row.rank) stop++;
    if (start.row.rank !== cut.row.rank && rows[stop] === start.row) continue;
    const tied = rows.slice(at, stop);
    if (stop === end || tied.some(row => parents.get(row) !== owner)) continue;
    rows.copyWithin(at, stop, end);
    tied.forEach((row, i) => { rows[end - tied.length + i] = row; });
  }
  for (let at = 0; parents.size && at < rows.length;) {
    const first = rows[at], parent = first && parents.get(first);
    if (!parent || beats.has(parent) || visualPrefixOf(roots.beats.get(parent)?.get(VISUAL_PREFIX))?.kind !== "start") {
      at++;
      continue;
    }
    let end = at + 1;
    while (end < rows.length) {
      const row = rows[end];
      if (!row || parents.get(row) !== parent) break;
      end++;
    }
    if (end > at + 1) rows.splice(at, end - at, ...orderSurvivingParts(roots, rows.slice(at, end)));
    at = end;
  }
  const overlap = new Map<string, string>(), competing = new Set<string>();
  // why: concurrent cuts can name the same parent. A later edit must carry the intervening empty members too.
  for (const group of groups.values()) {
    const cuts = group.filter(({ prefix }) => prefix.kind === "cut");
    const first = cuts[0], last = cuts.at(-1);
    if (!first || !last || first === last || !group.some(({ prefix }) => prefix.kind === "start")) continue;
    for (const { prefix } of group) if (prefix.kind === "start") competing.add(prefix.root);
    const suffix = first.prefix.owner === first.prefix.last ? first : last;
    // why: a concurrent cut above the suffix can carry the other writer's Visual. A later assignment
    // must find that visible predecessor even though the stored join still names the original last member.
    let above: string | undefined;
    for (const entry of group) {
      if (entry === suffix) break;
      const { row, prefix } = entry;
      if (above && prefix.kind !== "start") {
        const join = nativeJoinOf(roots.beats.get(row.block.id));
        const prior = join && visualPrefixOf(roots.beats.get(join.into)?.get(VISUAL_PREFIX));
        if (join?.into === prefix.last || prior?.root === prefix.root) overlap.set(row.block.id, above);
      }
      above = row.block.id;
    }
    let previous = suffix.prefix.last;
    for (const { row, prefix } of group.slice(group.indexOf(suffix))) {
      if (prefix.kind === "start") continue;
      overlap.set(row.block.id, previous);
      previous = row.block.id;
    }
  }
  const rejoined = new Map<string, NativeRejoinedPrefix>(), divided: DividedVisual<T>[] = [];
  const separated = new Set<string>();
  // why: concurrent splits can leave empty tails on the same row even when their joins name different beats.
  function emptyTailsBefore(member: T, into: string, tailOf?: string): T[] {
    if (!tailOf) return [];
    const tails: T[] = [];
    for (let i = rows.indexOf(member) - 1; i >= 0; i--) {
      const row = rows[i];
      if (!row || row.rank !== member.rank || row.block.kind !== "b" || row.block.id === into ||
          nativeJoinOf(roots.beats.get(row.block.id))?.tailOf !== tailOf || !empty(row.block.id)) break;
      tails.push(row);
    }
    return tails;
  }
  // why: joining a member back to its own Visual replaces its old join. The earlier cut still links
  // the two markers beside the original members, as long as neither has moved away from its marker.
  function beforeRejoinedPart(row: T, owner: string, last: string) {
    const i = ranked.indexOf(row), part = ranked[i + 1], previous = ranked[i - 1];
    if (!previous || !part || part.rank !== row.rank || previous.rank === row.rank) return;
    const record = roots.beats.get(part.block.id), cut = visualPrefixOf(record?.get(VISUAL_PREFIX));
    if (cut?.kind !== "part" || cut.owner !== owner || cut.last !== last ||
        nativeJoinOf(record)?.into !== previous.block.id) return;
    for (let at = i - 1; at >= 0; at--) {
      const marker = ranked[at];
      if (!marker || marker.rank !== previous.rank || marker.block.kind !== "b") return;
      if (visualPrefixOf(roots.beats.get(marker.block.id)?.get(VISUAL_PREFIX))?.root !== cut.root) {
        return at < i - 1 ? marker : undefined;
      }
    }
  }
  function originalMembers(owner: string, last: string, seam?: { row: T; into: string }) {
    const members = new Set<T>();
    let current = beats.get(last);
    while (current && !members.has(current)) {
      members.add(current);
      if (current.block.id === owner) return members;
      if (!empty(current.block.id)) break;
      const join = nativeJoinOf(roots.beats.get(current.block.id));
      if (join) for (const tail of emptyTailsBefore(current, join.into, join.tailOf)) members.add(tail);
      if (!join) break;
      const into = current === seam?.row ? seam.into : overlap.get(current.block.id) ?? join.into;
      const prefix = visualPrefixOf(roots.beats.get(into)?.get(VISUAL_PREFIX));
      const prior = prefix?.kind === "start" && prefix.owner === current.block.id && prefix.last === current.block.id
        ? beforeRejoinedPart(current, owner, last) : undefined;
      current = prior ?? beats.get(into);
    }
    return null;
  }
  // why: after concurrent moves the visible split can include tails whose stored join names a different row.
  // Only extend an intact chain inside the same uninterrupted split, never across a rejoin.
  function visibleMembers(owner: string, last: string, parts: Set<T>, stored: Set<T> | null) {
    const record = roots.beats.get(owner), from = record?.get(SPLIT_FROM);
    // why: two assignments or a surviving Visual part can leave a visible prefix carrying markers
    // whose stored joins name another beat.
    const prefix = visualPrefixOf(record?.get(VISUAL_PREFIX));
    const shared = prefix?.kind === "start" ? prefix : null;
    if (typeof from !== "string" && !shared) return stored;
    const join = nativeJoinOf(record), into = join && beats.get(join.into);
    // why: rejoining this very Visual keeps all the displayed members of the remainder.
    if (stored && join && (!into || !parts.has(into))) return stored;
    const first = beats.get(owner), tail = beats.get(last);
    if (!first || !tail) return stored;
    const start = rows.indexOf(first), end = rows.indexOf(tail);
    if (start >= end || stored && end - start < stored.size) return stored;
    const members = new Set<T>();
    let next = tail;
    for (let i = end; i >= start; i--) {
      const row = rows[i];
      if (!row || parts.has(row)) continue;
      if (row.block.kind !== "b") return stored;
      // why: later assignments on this remainder can interleave their markers with the earlier split's tails.
      const parent = parents.get(row), origin = parent && beats.get(parent);
      if (origin && parts.has(origin) && !stored?.has(row)) continue;
      if (parent === owner && !stored?.has(row) &&
          visualPrefixOf(roots.beats.get(row.block.id)?.get(VISUAL_PREFIX))?.owner === owner) continue;
      if (row !== tail) {
        const beat = roots.beats.get(next.block.id), join = nativeJoinOf(beat);
        if (!join || !empty(next.block.id)) return stored;
        if (shared) {
          const sibling = visualPrefixOf(beat?.get(VISUAL_PREFIX));
          const sameGroup = sibling && sibling.kind !== "start" && sibling.owner === shared.owner && sibling.last === shared.last;
          const ownCut = sibling && sibling.kind !== "start" && sibling.owner === owner;
          const rejoinedOwner = next.block.id === shared.owner && join.into === owner;
          if (!sameGroup && !ownCut && !rejoinedOwner) return stored;
        } else if (join.into !== row.block.id && join.tailOf !== from) {
          const prefix = visualPrefixOf(beat?.get(VISUAL_PREFIX));
          if (!prefix || prefix.owner !== from || prefix.kind === "start") return stored;
        }
      }
      members.add(row);
      next = row;
    }
    if (stored && (members.size <= stored.size || [...stored].some(row => !members.has(row)))) return stored;
    let later: T | undefined;
    for (const row of members) {
      if (later) overlap.set(later.block.id, row.block.id);
      later = row;
    }
    return members;
  }
  // why: a later join lives before the Visual in storage. Once divided, its boundaries travel with it to the suffix.
  for (const [key, group] of groups) {
    const start = group.find(({ prefix }) => prefix.kind === "start");
    const cut = group.find(({ prefix }) => prefix.kind === "cut");
    if (!start || !cut || group.some(({ prefix }) => prefix.root !== start.prefix.root)) continue;
    const { owner, last, root } = start.prefix;
    const join = nativeJoinOf(roots.beats.get(owner));
    if (join && group.some(({ row }) => row.block.id === join.into)) {
      const members = originalMembers(owner, last);
      if (members) {
        for (const { row } of group) members.add(row);
        if (endsJoin(owner, owner)) rejoined.set(owner, { root, last, cut: cut.row.block.id });
        divided.push({ root, owner, into: join.into, members, split: splitParents.has(root) || splitParents.has(owner) });
      }
    }
    // why: joining a later Visual on the same owner does not consume the earlier Visual's links.
    const linked = join && visualPrefixOf(roots.beats.get(join.into)?.get(VISUAL_PREFIX));
    if (linked?.owner === owner && linked.root !== root) continue;
    const first = beats.get(owner);
    if (!first) continue;
    const displaced = first.rank !== start.row.rank;
    // why: a peer can redo a move of the empty owner after Enter took the entire separator.
    // Only its contiguous markers may follow the registered end back to the Visual.
    if (displaced && (owner !== last || join?.into !== root || group.length !== 2 || cut.row.rank !== start.row.rank ||
        nativeJoinOf(roots.beats.get(cut.row.block.id))?.into !== owner || !empty(owner) || !empty(cut.row.block.id))) continue;
    const at = rows.indexOf(first), end = rows.indexOf(start.row), tail = rows[end - 1];
    if (!tail || end >= rows.indexOf(cut.row) || !endsJoin(tail.block.id, owner)) continue;
    const members = originalMembers(owner, last);
    if (!members) continue;
    let from = at, moved = 0;
    if (displaced) {
      while (rows[at + moved]?.rank === first.rank && rows[at + moved]?.index === first.index + moved) moved++;
      from = end - (start.row.index - first.index - moved);
    }
    if (from < 0 || from >= end) continue;
    const run = rows.slice(from, end);
    if (displaced) {
      if (run.some(row => row.rank !== start.row.rank) || !run.some(row => {
        const sources = roots.beats.get(row.block.id)?.get(SPLIT_SOURCE);
        return Array.isArray(sources) && sources.includes(cut.row.block.id);
      })) continue;
      run.unshift(...rows.slice(at, at + moved));
    }
    if (run.some((row, i) => row.block.kind !== "b" || row.index !== first.index + i || i > 0 && members.has(row))) continue;
    const splitFromGroup = (row: T) => {
      const parent = roots.beats.get(row.block.id)?.get(SPLIT_FROM);
      return parent === owner || parent === root;
    };
    if (run.length === 1) {
      rejoined.set(owner, { root, last, cut: cut.row.block.id });
      if (!splitParents.has(owner) && !splitParents.has(root)) continue;
    }
    rows.splice(from, end - from);
    if (moved) rows.splice(rows.indexOf(first), moved);
    for (const row of Array.from(members).reverse()) {
      if (row === first) continue;
      const index = rows.indexOf(row);
      const next = rows[index + 1];
      const link = next && nativeJoinOf(roots.beats.get(next.block.id));
      const carrier = next && !members.has(next) && splitFromGroup(next) && link?.tailOf &&
        run.some(item => item.block.id === link.into) && empty(next.block.id);
      run.push(...rows.splice(index, carrier ? 2 : 1));
    }
    rows.splice(rows.indexOf(cut.row), 0, ...run);
    // why: a selection with two cuts can leave empty Visual members between them. Both cuts share the original Visuals.
    for (const { row } of group) members.add(row);
    for (const row of rows.filter(entry => members.has(entry))) {
      const join = nativeJoinOf(roots.beats.get(row.block.id)), into = join && beats.get(join.into);
      if (!into || !members.has(into) || !empty(row.block.id)) continue;
      const index = rows.indexOf(row), after = rows.indexOf(into) + 1;
      if (after >= index || !rows.slice(after, index).every(splitFromGroup)) continue;
      rows.splice(index, 1);
      rows.splice(after, 0, row);
    }
    // why: a peer can divide the suffix before seeing this join. Gathering its parts back at the
    // old cut would steal the lower words and can displace a beat joined above the Visual.
    if (join?.into === root && group.some(({ row, prefix }) => {
      if (prefix.kind !== "part") return false;
      const previous = rows[rows.indexOf(row) - 1];
      if (!previous || members.has(previous) || parents.get(previous) !== owner) return false;
      const record = roots.beats.get(previous.block.id);
      return record?.get(SPLIT_FROM) === owner && !nativeJoinOf(record);
    })) {
      separated.add(root);
      continue;
    }
    groups.delete(key);
  }
  // why: a split takes its rank from the text it divides. Only empty members carrying the old Visual move back up.
  for (const { row, source, previous: preceding } of splitSourceOrder(roots, splits, parents, beats)) {
    const member = beats.get(source), join = nativeJoinOf(roots.beats.get(source));
    const into = join && beats.get(overlap.get(source) ?? join.into);
    if (!member || !into || !empty(source)) continue;
    // why: a later join can extend the original Visual beyond its recorded last member.
    if (divided.length && !parents.has(member)) parents.set(member, into.block.id);
    const at = rows.indexOf(member), split = rows.indexOf(row);
    if (split >= at) continue;
    let above = rows.indexOf(into);
    // why: two concurrent splits can leave adjacent empty tails on a rejoined sibling. Moving the row
    // gives them separate ranks, and either writer's tail can be the one that names the sibling.
    if (join?.tailOf && at > split + 1) {
      const prior = rows[split - 1], other = rows[at - 1], owner = parents.get(row);
      if (prior && other && owner && rows[split - 2]?.block.id === owner && parents.get(prior) === join.tailOf &&
          (!preceding || preceding === prior.block.id) && other.block.kind === "b" &&
          prior.rank <= other.rank && other.rank <= member.rank) {
        const link = nativeJoinOf(roots.beats.get(prior.block.id)), sibling = nativeJoinOf(roots.beats.get(other.block.id));
        if (link?.inline && link.into === owner && sibling?.tailOf === join.tailOf &&
            (join.into === prior.block.id || sibling.into === prior.block.id) && empty(other.block.id)) {
          rows.splice(split, 0, ...rows.splice(at - 1, 2));
          continue;
        }
      }
    }
    if (preceding && join?.tailOf && join.tailOf === parents.get(row)) {
      const prior = beats.get(preceding);
      if (prior && parents.get(prior) === join.tailOf && empty(preceding)) {
        const index = rows.indexOf(prior);
        if (index > above && index < split) above = index;
      }
    }
    // why: rejoining sibling splits can leave a tail pointing into an earlier row. Its visible predecessor
    // is the last attached sibling, including the one carrying the join separator.
    if (join?.tailOf) {
      const owner = parents.get(row), first = owner && beats.get(owner);
      if (first && parents.get(first) === join.tailOf) {
        let end = rows.indexOf(first);
        // why: rejoining a moved sibling can leave an empty tail pointing past the new cut.
        if (above >= split && end < split && parents.get(into) === join.tailOf &&
            into.rank !== member.rank && first.rank === row.rank &&
            !(nativeJoinOf(roots.beats.get(into.block.id))?.into === (preceding ?? owner) && empty(into.block.id))) {
          // why: a Visual on a split moved above its source inherits the split's old links. The empty
          // tail still immediately follows its own sibling below, and would become a blank row above.
          const parent = beats.get(join.tailOf);
          if (parent && first.rank < parent.rank && into.rank > first.rank && at === above + 1 &&
              visualPrefixOf(roots.beats.get(row.block.id)?.get(VISUAL_PREFIX))?.owner === owner) continue;
          rows.splice(split, 0, ...rows.splice(at, 1));
          continue;
        }
        while (end + 1 < split) {
          const part = rows[end + 1], prior = rows[end];
          if (!part || !prior || parents.get(part) !== join.tailOf) break;
          const link = nativeJoinOf(roots.beats.get(part.block.id));
          if (!link || link.into !== prior.block.id && link.tailOf !== join.tailOf) break;
          end++;
        }
        if (end < split && end > above) {
          rows.splice(end + 1, 0, ...rows.splice(at, 1));
          continue;
        }
      }
    }
    if (above >= split) {
      if (into === row) continue;
      // why: a rejoined split can point to an empty member that a later source will bring above this cut.
      // Keep the Visual above the cut too, even while the two links still sort in reverse order.
      if (join?.inline && parents.has(row) && parents.get(member) === parents.get(row) &&
          nativeJoinOf(roots.beats.get(into.block.id))?.into === parents.get(row) && empty(into.block.id)) {
        // why: a peer can move all three joined members below the cut. Their Visual still belongs to the moved head.
        if (at === above + 1 && rows[above - 1]?.block.id === parents.get(row)) continue;
        rows.splice(split, 0, ...rows.splice(at, 1));
        continue;
      }
      // why: a move can leave an old cut or part attached to this split in the displayed row only.
      const owner = parents.get(row), first = owner && beats.get(owner);
      const cut = visualPrefixOf(roots.beats.get(source)?.get(VISUAL_PREFIX));
      if (first && cut && cut.kind !== "start" && parents.get(first) === cut.owner) {
        const start = rows.indexOf(first);
        if (start < split && rows.slice(start + 1, at).every(part => parents.get(part) === owner)) {
          rows.splice(start + 1, 0, ...rows.splice(at, 1));
          joinedAfter.set(source, first.block.id);
          continue;
        }
      }
      // why: rejoining a split can put several empty tails below a later cut in reverse order.
      if (!join) continue;
      const earlier = !join.tailOf && owner && parents.get(member) === owner && roots.beats.get(source)?.get(SPLIT_SOURCE);
      if (!join.tailOf && !Array.isArray(earlier)) continue;
      const pending = new Set<T>([member]);
      let previous = into, index = above;
      while (index > split && !pending.has(previous)) {
        const link = nativeJoinOf(roots.beats.get(previous.block.id));
        if (!link || link.tailOf !== join.tailOf || !empty(previous.block.id)) break;
        if (Array.isArray(earlier) && !earlier.includes(previous.block.id)) break;
        const next = beats.get(link.into);
        if (!next) break;
        pending.add(previous);
        previous = next;
        index = rows.indexOf(previous);
      }
      if (index >= split) continue;
      for (const part of [...pending].reverse()) rows.splice(++index, 0, ...rows.splice(rows.indexOf(part), 1));
      continue;
    }
    const count = join ? emptyTailsBefore(member, join.into, join.tailOf).length : 0;
    rows.splice(above + 1, 0, ...rows.splice(at - count, count + 1));
  }
  // why: removing an empty split leaves its surviving tail beside the original empty joined source.
  // Keep that empty source with its parent so it does not surface as an extra blank row.
  for (const row of ranked) {
    if (row.block.kind !== "b") continue;
    const link = nativeJoinOf(roots.beats.get(row.block.id));
    if (!link?.tailOf || beats.has(link.into)) continue;
    const removed = roots.beats.get(link.into), sources: unknown = removed?.get(SPLIT_SOURCE);
    if (removed?.get(SPLIT_FROM) !== link.tailOf || !Array.isArray(sources)) continue;
    for (const source of sources) {
      if (typeof source !== "string" || !empty(source)) continue;
      const member = beats.get(source), join = nativeJoinOf(roots.beats.get(source));
      const into = join && beats.get(overlap.get(source) ?? join.into);
      if (!member || !into || member.rank !== row.rank) continue;
      const at = rows.indexOf(member), above = rows.indexOf(into);
      if (above >= 0 && above < at && rows[at + 1] === row) {
        rows.splice(above + 1, 0, ...rows.splice(at, 1));
      }
    }
  }
  // why: after a split races a rejoin, another split above can interleave the tails of the two rows.
  // Only separate intact chains when the lower row continues on the far side of the interruption.
  let checked: T | undefined;
  for (const { row } of splits) {
    if (row === checked) continue;
    checked = row;
    const parent = parents.get(row);
    if (!parent || !splitParents.has(parent)) continue;
    const original = beats.get(parent), upper = original && parents.get(original);
    if (!upper || !nativeJoinOf(roots.beats.get(parent))) continue;
    const i = rows.indexOf(row), previous = rows[i - 1], next = rows[i + 1];
    if (!previous || !next || next.block.kind !== "b") continue;
    const first = nativeJoinOf(roots.beats.get(next.block.id));
    if (first?.tailOf !== upper || first.into !== previous.block.id) continue;
    const before: T[] = [], after = [row];
    let end = i + 1, above = previous.block.id, below = row.block.id;
    for (let part = rows[end]; part && part.block.kind === "b"; part = rows[++end]) {
      const id = part.block.id, link = nativeJoinOf(roots.beats.get(id));
      if (link?.tailOf === upper && link.into === above && empty(id)) {
        above = id;
        before.push(part);
      } else if (link?.tailOf === parent && link.into === below) {
        below = id;
        after.push(part);
      } else break;
    }
    if (after.length > 1 && after.at(-1) === rows[end - 1]) {
      rows.splice(i, end - i, ...before, ...after);
    }
  }
  // why: a split inside a joined member can leave its empty continuation below a moved neighbour.
  // Only follow the original source while their markers still touch and the split has no children.
  if (splits.length) {
    const owners = new Set(parents.values());
    for (let j = 1; j < rows.length; j++) {
      const tail = rows[j], prior = rows[j - 1];
      if (!tail || !prior || tail.block.kind !== "b" || tail.rank <= prior.rank) continue;
      const link = nativeJoinOf(roots.beats.get(tail.block.id));
      if (!link?.tailOf || owners.has(link.into)) continue;
      const row = beats.get(link.into);
      if (!row || parents.get(row) !== link.tailOf || !empty(tail.block.id)) continue;
      const owner = parents.get(prior);
      if (owner) {
        // why: an empty continuation can interrupt a different pair of rejoined splits. A Visual's
        // internal links alone do not establish a rejoin, especially after a peer moves its owner.
        const next = rows[j + 1], record = next?.block.kind === "b" && roots.beats.get(next.block.id);
        if (!record || owner === link.tailOf || row.rank > prior.rank || record.get(SPLIT_FROM) !== owner ||
            !nativeJoinOf(record)?.inline) continue;
      } else if (row.rank >= prior.rank) continue;
      const earlier = nativeJoinOf(roots.beats.get(link.into));
      const from = earlier?.tailOf === link.tailOf ? earlier.into : link.into;
      const member = ranked[ranked.indexOf(tail) - 1], sources = roots.beats.get(from)?.get(SPLIT_SOURCE);
      if (!member || member.block.kind !== "b" || member.rank !== tail.rank || !Array.isArray(sources) || !sources.includes(member.block.id)) continue;
      const join = nativeJoinOf(roots.beats.get(member.block.id)), predecessor = join && beats.get(join.into);
      if (!predecessor || predecessor.rank !== row.rank || predecessor.block.id === link.tailOf) continue;
      const i = rows.indexOf(row);
      if (i < j && rows.indexOf(member) < i) rows.splice(i + 1, 0, ...rows.splice(j, 1));
    }
  }
  const cutOwners = new Map<T, string>();
  for (const group of groups.values()) {
    if (!group.some(({ prefix }) => prefix.kind === "start")) continue;
    for (const { row, prefix } of group) if (prefix.kind === "cut") {
      cutOwners.set(row, prefix.owner);
    }
  }
  const lastCut = new Map<string, T>();
  if (cutOwners.size) for (const row of rows) {
    const owner = cutOwners.get(row);
    if (owner) lastCut.set(owner, row);
  }
  // why: after two writers cut a rejoin, a third selection can start between their interleaved parts.
  // The first empty part below it continues the remainder, not the words already above the new selection.
  function overlappingRemainder(start: T, owner: string, last: string) {
    if (owner === last || visualPrefixOf(roots.beats.get(owner)?.get(VISUAL_PREFIX))?.kind !== "start") return;
    const row = rows[rows.indexOf(start) + 1];
    if (!row || row.block.kind !== "b" || row.rank !== start.rank) return;
    const part = visualPrefixOf(roots.beats.get(row.block.id)?.get(VISUAL_PREFIX));
    if (part?.kind !== "part" || part.root === start.block.id || part.owner !== owner || !empty(row.block.id)) return;
    const earlier = groups.get(JSON.stringify([owner, part.last]));
    const cut = earlier?.find(item => item.prefix.root === part.root && item.prefix.kind === "cut");
    if (!cut || !competing.has(part.root) && joinedAfter.get(cut.row.block.id) !== part.root) return;
    // why: Undo can remove the other writer's last marker. Only follow the surviving parts of the same cut.
    if (!roots.beats.get(last)) {
      const tail = earlier?.findLast(item => item.prefix.root === part.root);
      if (tail?.prefix.kind !== "part") return;
      last = tail.row.block.id;
    }
    const end = visualPrefixOf(roots.beats.get(last)?.get(VISUAL_PREFIX));
    if (end?.kind !== "part" || end.owner !== owner || end.last !== part.last) return;
    return { row, into: part.last, last };
  }
  for (const group of groups.values()) {
    const start = group.find(({ prefix }) => prefix.kind === "start");
    const cut = group.find(({ prefix }) => prefix.kind === "cut");
    if (!cut || !start && (beats.has(cut.prefix.root) || !nativeJoinOf(roots.beats.get(cut.row.block.id)))) continue;
    const { owner } = cut.prefix;
    const seam = start && start.prefix.root === cut.prefix.root && cutStillFollows(roots, cut.row.block.id, cut.prefix.last)
      ? overlappingRemainder(start.row, owner, cut.prefix.last) : undefined;
    const last = seam?.last ?? cut.prefix.last;
    const parts = new Set(group.map(item => item.row));
    const stored = originalMembers(owner, last, seam);
    const members = start && owner !== last ? visibleMembers(owner, last, parts, stored) : stored;
    if (!members || !empty(owner, true)) continue;
    const first = beats.get(owner), tail = beats.get(last), index = rows.indexOf(cut.row);
    const interleaved = first && tail && rows.indexOf(first) < index && index < rows.indexOf(tail) &&
      cutStillFollows(roots, cut.row.block.id, last);
    // why: moving the remainder above a prefix changes where the Visual belongs. The adjacent parts
    // of the remainder still need their join links even when their ranks already put them in order.
    if (!start || rows.indexOf(start.row) < index || interleaved) {
      const suffix = lastCut.get(owner);
      const target = members.size > 1 && suffix && !members.has(suffix) ? suffix : cut.row;
      for (const member of members) rows.splice(rows.indexOf(member), 1);
      rows.splice(rows.indexOf(target), 0, ...Array.from(members).reverse());
      for (const member of members) {
        const previous = member === seam?.row ? seam.into : overlap.get(member.block.id);
        if (previous) joinedAfter.set(member.block.id, previous);
      }
      if (seam && members.has(seam.row)) separated.add(owner);
      joinedAfter.set(target.block.id, last);
      if (start && nativeJoinOf(roots.beats.get(owner))?.into === start.row.block.id) {
        // why: splitting the row above can strand its empty tails between a rejoined Visual and its owner.
        const at = rows.indexOf(start.row);
        let end = at, previous = rows[at - 1];
        for (let tail = rows[end + 1]; previous && tail && tail !== first; tail = rows[end + 1]) {
          const join = nativeJoinOf(roots.beats.get(tail.block.id));
          if (!join?.tailOf || join.into !== previous.block.id || !empty(tail.block.id)) break;
          previous = tail;
          end++;
        }
        if (end > at && rows[end + 1] === first) rows.splice(end, 0, ...rows.splice(at, 1));
      }
    }
    for (const { row, prefix } of group) {
      if (prefix.kind === "start") continue;
      const at = rows.indexOf(row), previous = rows[at - 1], next = rows[at + 1];
      if (prefix.kind === "part" && next && nativeJoinOf(roots.beats.get(next.block.id))?.tailOf === owner) {
        joinedAfter.set(next.block.id, row.block.id);
      }
      // why: when two writers cut the same rejoined Visuals, the other writer's start is not this cut's owner.
      const prior = previous && parts.has(previous) && visualPrefixOf(roots.beats.get(previous.block.id)?.get(VISUAL_PREFIX));
      if (prior && prior.kind === "start" && prior.root !== prefix.root && prefix.kind === "cut" &&
          visualPrefixOf(roots.beats.get(prefix.last)?.get(VISUAL_PREFIX))?.kind === "start") continue;
      if (previous && (members.has(previous) || parts.has(previous) ||
          roots.beats.get(previous.block.id)?.get(SPLIT_FROM) === owner)) joinedAfter.set(row.block.id, previous.block.id);
    }
  }
  // why: a later or nested Visual on the same owner can inherit an earlier rank than its unmoved
  // predecessor Visual; keep it after that predecessor while both still precede its cut.
  for (const group of groups.values()) {
    const start = group.find(({ prefix }) => prefix.kind === "start");
    const cut = group.find(({ prefix }) => prefix.kind === "cut");
    if (!start || !cut || start.prefix.root !== cut.prefix.root) continue;
    const outer = visualPrefixOf(roots.beats.get(start.prefix.owner)?.get(VISUAL_PREFIX));
    const prev = previousPrefix(roots, start.prefix) ?? (outer?.kind === "start" ? previousPrefix(roots, outer) : null);
    const prevRow = prev ? beats.get(prev) : undefined, ownerRow = beats.get(start.prefix.owner);
    if (!prevRow || !ownerRow || start.row.rank >= prevRow.rank || prevRow.rank > ownerRow.rank || prevRow.rank > cut.row.rank) continue;
    const from = rows.indexOf(start.row), after = rows.indexOf(prevRow), limit = rows.indexOf(cut.row);
    if (from < 0 || after <= from || limit <= after) continue;
    let slot = after + 1;
    while (slot < limit) {
      const next = rows[slot], above = rows[slot - 1];
      if (!next || !above || next.block.kind !== "b") break;
      const into = joinedAfter.get(next.block.id) ?? nativeJoinOf(roots.beats.get(next.block.id))?.into;
      if (into !== above.block.id) break;
      slot++;
    }
    rows.splice(slot - 1, 0, ...rows.splice(from, 1));
  }
  if (splits.length) {
    placeEmptySplitTails(roots, rows, parents, beats, empty);
    keepEmptySourcesTogether(roots, rows, joinedAfter, empty);
  }
  // why: gathering the old rejoin again would pull words from above the new selection past it on Undo.
  const remaining = separated.size ? divided.filter(group => !separated.has(group.root)) : divided;
  return { rows: orderDividedRows(roots, ranked, rows, remaining, parents, beats, joinedAfter), joinedAfter, rejoined };
}
