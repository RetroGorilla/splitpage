const SHORTEST_CUT_NAME = 96;

export function mountIdentityChipFit(window: Window): { dispose: () => void } {
  const { ResizeObserver: Resize, MutationObserver: Mutation } = window as Window & typeof globalThis;
  const chip = window.document.getElementById("identity-chip");
  const name = window.document.getElementById("identity-name");
  const toolbar = chip?.parentElement;
  if (!chip || !name || !toolbar || !Resize || !Mutation) return { dispose: () => {} };

  function fit(chip: HTMLElement, name: HTMLElement): void {
    chip.classList.remove("is-dot");
    const limit = Math.floor(parseFloat(window.getComputedStyle(name).maxWidth) || Infinity);
    chip.classList.toggle("is-dot", name.clientWidth < Math.min(name.scrollWidth, limit, SHORTEST_CUT_NAME));
  }

  // why: the chip is not observed; its space changes only with the toolbar and the chip's neighbours
  const resize = new Resize(() => fit(chip, name));
  function watch(toolbar: HTMLElement, chip: HTMLElement): void {
    resize.observe(toolbar);
    for (const child of Array.from(toolbar.children)) if (child !== chip) resize.observe(child);
  }
  const mutation = new Mutation(() => {
    watch(toolbar, chip);
    fit(chip, name);
  });
  watch(toolbar, chip);
  mutation.observe(toolbar, { childList: true, characterData: true, subtree: true });
  return {
    dispose: () => {
      resize.disconnect();
      mutation.disconnect();
      chip.classList.remove("is-dot");
    }
  };
}
