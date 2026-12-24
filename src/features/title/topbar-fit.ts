const SHORTEST_CUT_NAME = 96;
const TITLE_ROOM = 120;
const TIGHT_BELOW = 1360;
const FIT_CLASSES = ["is-tight-bar", "is-short-steps"];

function fitChip(window: Window, chip: HTMLElement, name: HTMLElement): void {
  const limit = Math.floor(parseFloat(window.getComputedStyle(name).maxWidth) || Infinity);
  chip.classList.toggle("is-dot", name.clientWidth < Math.min(name.scrollWidth, limit, SHORTEST_CUT_NAME));
}

function titleRoom(left: HTMLElement): number | null {
  const shown = Array.from(left.children).filter(child => child.getBoundingClientRect().width > 0);
  const title = shown.find(child => child.matches("#doc-title, #writer-title"))?.getBoundingClientRect();
  const last = shown[shown.length - 1]?.getBoundingClientRect();
  return title && last ? left.getBoundingClientRect().right - title.left - (last.right - title.right) : null;
}

function fitSteps(window: Window, row: HTMLElement, left: HTMLElement): void {
  if (!row.querySelector(".shared-trigger")) { row.classList.remove(...FIT_CLASSES); return; }
  if (titleRoom(left) === null) return;
  const short = (): boolean => (titleRoom(left) ?? TITLE_ROOM) < TITLE_ROOM;
  row.classList.remove(...FIT_CLASSES);
  row.classList.add("is-fitting");
  row.classList.toggle("is-tight-bar", window.innerWidth < TIGHT_BELOW || short());
  row.classList.toggle("is-short-steps", short());
  row.classList.remove("is-fitting");
}

export function mountTopbarFit(window: Window): { dispose: () => void } {
  const { ResizeObserver: Resize, MutationObserver: Mutation } = window as Window & typeof globalThis;
  const row = window.document.querySelector<HTMLElement>(".topbar-row");
  const left = row?.querySelector<HTMLElement>(".topbar-left");
  const steps = row?.querySelector<HTMLElement>(".flow-seg");
  const chip = window.document.getElementById("identity-chip");
  const name = window.document.getElementById("identity-name");
  const toolbar = chip?.parentElement;
  if (!row || !left || !steps || !chip || !name || !toolbar || !Resize || !Mutation) return { dispose: () => {} };

  const badges = (): string => Array.from(steps.querySelectorAll<HTMLElement>(".comments-badge"), badge => badge.hidden ? "" : badge.textContent).join("|");
  let shownBadges = badges();
  function fit(): void {
    // why: the steps are measured beside the full name, or one width could answer two ways
    (chip as HTMLElement).classList.remove("is-dot");
    fitSteps(window, row as HTMLElement, left as HTMLElement);
    fitChip(window, chip as HTMLElement, name as HTMLElement);
  }

  // why: the chip is not observed; its space changes only with the toolbar and the chip's neighbours
  const resize = new Resize(fit);
  function watch(toolbar: HTMLElement, chip: HTMLElement): void {
    resize.observe(toolbar);
    for (const child of Array.from(toolbar.children)) if (child !== chip) resize.observe(child);
  }
  const mutation = new Mutation(() => {
    watch(toolbar, chip);
    fit();
  });
  // why: the counts are written again after every edit, and only a changed one can change what fits
  const counted = new Mutation(() => {
    const now = badges();
    if (now === shownBadges) return;
    shownBadges = now;
    fit();
  });
  resize.observe(row);
  watch(toolbar, chip);
  mutation.observe(toolbar, { childList: true, characterData: true, subtree: true });
  counted.observe(steps, { childList: true, characterData: true, attributes: true, attributeFilter: ["hidden"], subtree: true });
  return {
    dispose: () => {
      resize.disconnect();
      mutation.disconnect();
      counted.disconnect();
      chip.classList.remove("is-dot");
      row.classList.remove(...FIT_CLASSES);
    }
  };
}
