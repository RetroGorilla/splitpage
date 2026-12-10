export interface PlainTagKeyTarget {
  readonly close: () => void;
  readonly cancel: () => void;
  readonly emptyAtCaret: () => boolean;
  readonly cancelOnBackspace: () => boolean;
  readonly dismissSuggestion: () => boolean;
}

export function plainTagKeydown(event: KeyboardEvent, tag: PlainTagKeyTarget, beforeCancel: () => void): boolean {
  if (event.key === "Tab") { event.preventDefault(); tag.close(); return true; }
  if (event.key === "Escape") {
    event.preventDefault();
    event.stopPropagation();
    if (tag.dismissSuggestion()) return true;
    beforeCancel();
    tag.cancel();
    return true;
  }
  if (event.key === "Backspace" && tag.emptyAtCaret() && tag.cancelOnBackspace()) {
    event.preventDefault();
    return true;
  }
  return false;
}

export interface TypedTagListKeys {
  readonly move: (step: number) => void;
  readonly accept: () => boolean;
  readonly dismiss: () => void;
  readonly highlightsItem: () => boolean;
  readonly close: () => void;
}

export function typedTagListKeydown(event: KeyboardEvent, ownsList: boolean, list: TypedTagListKeys): boolean {
  if (!ownsList || event.isComposing || event.ctrlKey || event.metaKey || event.altKey) return false;
  if ((event.key === "ArrowDown" || event.key === "ArrowUp") && !event.shiftKey) {
    event.preventDefault();
    list.move(event.key === "ArrowDown" ? 1 : -1);
    return true;
  }
  // why: on the New row Tab keeps its job without a completion, such as finishing an open VFX: tag around the wrap
  if (event.key === "Tab" && !list.highlightsItem()) { list.close(); return false; }
  if (event.key === "Tab" || (event.key === "Enter" && !event.shiftKey)) {
    if (!list.accept()) return false;
    event.preventDefault();
    return true;
  }
  if (event.key === "Escape") {
    event.preventDefault();
    event.stopPropagation();
    list.dismiss();
    return true;
  }
  return false;
}

export function dismissesTagGhost(key: string): boolean {
  return ["Escape", "ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "Home", "End"].includes(key);
}
