import { listMotionOK, measureSpots, shiftFrom, slide, stopListMotion } from "../common/list-motion.ts";

const FASTER_BY_MS = 20;

function idOf(tile: Element): string {
  return (tile as HTMLElement).dataset.id ?? "";
}

function tilesIn(grid: Element): HTMLElement[] {
  return Array.from(grid.querySelectorAll<HTMLElement>(".pk-tile"));
}

function settle(tile: HTMLElement): void {
  tile.classList.remove("is-gliding");
  const letter = tile.querySelector(".pk-tile-letter");
  if (letter) stopListMotion(letter);
  stopListMotion(tile);
}

export function holdTiles(window: Window, grid: Element): () => void {
  const old = tilesIn(grid);
  const before = measureSpots(old, idOf);
  return function () {
    const tiles = tilesIn(grid);
    tiles.forEach(settle);
    const reordered = tiles.length === old.length && tiles.every(tile => before.has(idOf(tile))) && tiles.some((tile, i) => tile !== old[i]);
    if (!reordered || !listMotionOK(window)) return;
    for (const tile of tiles) {
      const shift = tile.classList.contains("is-dragging") ? null : shiftFrom(before.get(idOf(tile)), tile);
      if (!shift) continue;
      tile.classList.add("is-gliding");
      slide(window, tile, shift, FASTER_BY_MS).onfinish = () => { tile.classList.remove("is-gliding"); };
      // why: the letter names the slot, so it is carried back by as much as its tile is carried away
      const letter = tile.querySelector(".pk-tile-letter");
      if (letter) slide(window, letter, { dx: -shift.dx, dy: -shift.dy }, FASTER_BY_MS);
    }
  };
}
