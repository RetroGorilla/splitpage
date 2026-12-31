import type { AccountScriptRow, AccountScriptsPort, NewTabPorts } from "./ports.ts";
import { addListener } from "../common/listeners.ts";
import { menuKeydown } from "../common/menu-keys.ts";

type MenuItem = { readonly id: "remove" | "leave" | "open"; readonly label: string };

export function scriptMenuItems({ level, openId }: AccountScriptRow, offline: boolean): MenuItem[] {
  return [
    ...(level === "owner" && (openId !== null || !offline) ? [{ id: "open", label: "Open to stop sharing" } as const] : []),
    ...(openId !== null ? [{ id: "remove", label: "Remove from this device" } as const] : []),
    ...(level === "editor" || level === "viewer" ? [{ id: "leave", label: "Leave script…" } as const] : [])
  ];
}

export function createScriptMenu({ source, section, list, notices, confirm, refresh, row, offline }: Pick<NewTabPorts, "notices" | "confirm"> & {
  readonly source: AccountScriptsPort;
  readonly section: HTMLElement;
  readonly list: HTMLElement;
  readonly refresh: () => Promise<void>;
  readonly row: (key: string) => AccountScriptRow | undefined;
  readonly offline: () => boolean;
}) {
  const menu = document.createElement("div");
  menu.className = "newtab-menu";
  menu.setAttribute("role", "menu");
  menu.hidden = true;
  section.append(menu);
  let shownFor: string | null = null;
  let busy = false;

  const buttonFor = (key: string) => Array.from(list.querySelectorAll<HTMLElement>("[data-script-menu]"))
    .find(button => button.dataset.scriptMenu === key);
  const items = () => Array.from(menu.querySelectorAll<HTMLElement>("button"));

  function close(refocus: boolean): boolean {
    if (shownFor === null) return false;
    const button = buttonFor(shownFor);
    shownFor = null;
    menu.hidden = true;
    button?.setAttribute("aria-expanded", "false");
    if (refocus) button?.focus();
    return true;
  }

  function place(button: HTMLElement): void {
    button.setAttribute("aria-expanded", "true");
    const at = button.getBoundingClientRect(), { offsetWidth, offsetHeight } = menu;
    const below = at.bottom + 4;
    menu.style.left = Math.max(8, at.right - offsetWidth) + "px";
    menu.style.top = Math.max(8, below + offsetHeight > window.innerHeight - 8 ? at.top - 4 - offsetHeight : below) + "px";
  }

  function open(key: string, button: HTMLElement): void {
    const script = row(key);
    if (!script) return;
    close(false);
    menu.replaceChildren(...scriptMenuItems(script, offline()).map(({ id, label }) => {
      const item = document.createElement("button");
      item.type = "button";
      item.setAttribute("role", "menuitem");
      item.dataset.scriptAction = id;
      item.classList.toggle("danger", id === "leave");
      item.textContent = label;
      return item;
    }));
    menu.setAttribute("aria-label", button.getAttribute("aria-label") ?? "");
    menu.hidden = false;
    shownFor = key;
    place(button);
    items()[0]?.focus();
  }

  async function readyToDelete({ key, openId }: AccountScriptRow, name: string): Promise<"sent" | "unsent" | null> {
    if (openId === null) return "sent";
    const state = await source.copyState(key);
    if (state === "sent" || state === "unsent") return state;
    notices.show(state === "open" ? name + " is open on this device. Close it or open another script in its place, then try again."
      : "Could not check the copy of " + name + " on this device. Try again.", "warn");
    return null;
  }

  async function removeCopy(script: AccountScriptRow, name: string): Promise<void> {
    const state = await readyToDelete(script, name);
    if (!state) return;
    const listed = script.level !== null;
    const warnings = [
      ...(state === "unsent" ? ["Some changes to " + name + " are only on this device. Removing it deletes them."] : []),
      ...(listed ? [] : [name + " is not in your account's list, so you may not be able to open it again."])
    ];
    if (warnings.length && !confirm(warnings.join(" ") + " Remove it from this device?")) return;
    if (await source.removeCopy(script.key)) {
      notices.show("Removed " + name + " from this device." + (listed ? " It is still in your shared scripts." : ""), "ok");
    } else notices.show("Could not remove " + name + " from this device. Try again.", "warn");
  }

  async function leave(script: AccountScriptRow, name: string): Promise<void> {
    const state = await readyToDelete(script, name);
    if (!state) return;
    const here = script.openId !== null;
    if (!confirm("Leave " + name + "? It leaves your list on every device" + (here ? ", and its copy on this device is deleted" : "") +
      ". You need its link to come back." + (state === "unsent" ? " Some of your changes are only on this device and will be lost." : ""))) return;
    const outcome = await source.leave(script.key);
    if (outcome !== "left") {
      notices.show(outcome === "offline" ? "Could not reach the server, so you have not left " + name + ". Try again when you are online."
        : "Could not leave " + name + ". Try again.", "warn");
    } else if (here && !await source.removeCopy(script.key)) {
      notices.show("You left " + name + ", but its copy on this device could not be removed.", "warn");
    } else notices.show("You left " + name + ".", "ok");
  }

  async function run(action: string | undefined, script: AccountScriptRow): Promise<void> {
    if (action === "open") {
      Array.from(list.querySelectorAll<HTMLElement>(".newtab-recent-open")).find(button => button.dataset.row === script.key)?.click();
      return;
    }
    if (busy) return;
    busy = true;
    const name = "“" + (script.title || "Untitled Script") + "”";
    try { await (action === "leave" ? leave : removeCopy)(script, name); }
    catch { notices.show("Could not finish that for " + name + ". Try again.", "warn"); }
    finally { busy = false; }
    await refresh();
  }

  const stops = [
    addListener(list, "click", event => {
      const button = (event.target as Element).closest<HTMLElement>("[data-script-menu]");
      const key = button?.dataset.scriptMenu;
      if (!button || key === undefined) return;
      if (shownFor === key) close(true);
      else open(key, button);
    }),
    addListener(menu, "click", event => {
      const action = (event.target as Element).closest<HTMLElement>("[data-script-action]")?.dataset.scriptAction;
      const script = shownFor === null ? undefined : row(shownFor);
      if (!action) return;
      close(true);
      if (script) void run(action, script);
    }),
    addListener(menu, "keydown", event => { menuKeydown(event, items(), close); }),
    addListener(document, "pointerdown", event => {
      const target = event.target as Element;
      if (!menu.contains(target) && !target.closest("[data-script-menu]")) close(false);
    }),
    addListener(document, "scroll", () => { close(false); }, true),
    addListener(window, "resize", () => { close(false); })
  ];

  return {
    close,
    sync(): void {
      if (shownFor === null) return;
      const button = row(shownFor) && buttonFor(shownFor);
      if (button) place(button);
      else close(false);
    },
    dispose(): void {
      close(false);
      for (const stop of stops) stop();
    }
  };
}
