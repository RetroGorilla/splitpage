export interface FlowTagEditPorts {
  readonly openBeat: () => HTMLElement | null;
  readonly whilePainting: (paint: () => void) => boolean;
  readonly finish: (beat: HTMLElement, cancel: boolean) => void;
  readonly format: (beat: HTMLElement, command: "bold" | "italic" | "underline") => void;
}

export interface FlowTagEdit extends Pick<FlowTagEditPorts, "openBeat" | "whilePainting"> {
  readonly finish: () => void;
  readonly keydown: (event: KeyboardEvent) => boolean;
}

const FORMATS: Readonly<Record<string, "bold" | "italic" | "underline">> = { b: "bold", i: "italic", u: "underline" };

export function createFlowTagEdit(ports: FlowTagEditPorts): FlowTagEdit {
  function finish(cancel = false): void {
    const beat = ports.openBeat();
    if (beat) ports.finish(beat, cancel);
  }

  function keydown(event: KeyboardEvent): boolean {
    const beat = ports.openBeat();
    if (!beat || event.isComposing || event.keyCode === 229) return !!beat;
    const key = event.key.length === 1 ? event.key.toLowerCase() : event.key;
    const ctrl = event.ctrlKey || event.metaKey;
    if (key === "Escape" || key === "Enter") {
      event.preventDefault();
      event.stopPropagation();
      finish(key === "Escape");
      return true;
    }
    if (ctrl && !event.altKey && key === "f") return false;
    const history = ctrl && !event.altKey && (key === "z" || key === "y");
    const structure = event.altKey && (key === "Backspace" || !ctrl && (key === "ArrowUp" || key === "ArrowDown"));
    if (history || structure) {
      finish();
      return false;
    }
    const format = ctrl && !event.altKey && !event.shiftKey ? FORMATS[key] : undefined;
    // why: with only a caret there is nothing to mark yet, so the browser keeps the style for the next letter
    if (format && !window.getSelection()?.isCollapsed) {
      event.preventDefault();
      ports.format(beat, format);
    }
    return true;
  }

  return { openBeat: ports.openBeat, whilePainting: ports.whilePainting, finish: () => { finish(); }, keydown };
}
