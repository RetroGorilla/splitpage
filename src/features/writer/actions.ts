import type { ActionDefinition } from "../../application/actions.ts";
import type { WriterActionPorts } from "./ports.ts";
import { availableUnless, everyOverlayBut } from "../../application/screen.ts";

export function writerActions(owner: () => { readonly openWriter: (keepMark?: number) => void } | null, ports: WriterActionPorts): ActionDefinition[] {
  const definitions: ActionDefinition[] = [
    {
      id: "write",
      label: "Write",
      group: "View",
      icon: "i-pen",
      words: "writer narration word processor audio column",
      availability: () => {
        const screen = availableUnless(["loading", ...everyOverlayBut("writer")], ports.screen());
        const mounted = owner() ? screen : { ...screen, enabled: false };
        const button = document.getElementById("btn-write");
        return button !== null && !button.hidden ? mounted : { ...mounted, visible: false };
      },
      run: () => { owner()?.openWriter(); }
    }
  ];
  return definitions;
}
