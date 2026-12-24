import { onRefresh, onSessionChange, onStamped } from "./session-owner.ts";
import { documentLocation } from "./location-owner.ts";
import { onPreferenceChange, preferences, viewFlags } from "./preferences-owner.ts";
import { shotHiding } from "./shot-hiding.ts";
import { rowDrag } from "./editor-owners.ts";
import { screenListeners } from "../../features/rows/render.ts";

let stopScreen: (() => void) | null = null;

export function mountScreenFeature(): void {
  stopScreenFeature();
  const screen = screenListeners();
  let hidingPending = false;
  const stops: (() => void)[] = [
    onPreferenceChange((change, elsewhere) => {
      const name = preferences().nameOf(change.key);
      if (name) screen.preference(name, elsewhere);
    }),
    onSessionChange(screen.session),
    onRefresh(screen.refresh),
    onStamped(screen.stamped),
    shotHiding().onHiding(elsewhere => {
      if (elsewhere && rowDrag().dragging()) { hidingPending = true; return; }
      screen.hiding(elsewhere);
    }),
    rowDrag().onEnd(() => {
      if (!hidingPending) return;
      hidingPending = false;
      screen.hiding(true);
    }),
    documentLocation().onChange(screen.location),
    viewFlags().onChange(screen.flag)
  ];
  stopScreen = () => {
    while (stops.length) stops.pop()?.();
  };
}

export function stopScreenFeature(): void {
  const stop = stopScreen;
  stopScreen = null;
  stop?.();
}
