import type { SharedPopoverPorts } from "./ports.ts";
import type { PresencePeer } from "../../application/collaboration/presence.ts";
import { mountSharingPeople } from "./sharing-people.ts";
import { mountPasswordDialog } from "./password-dialog.ts";
import { handleDialogKey, restoreDialogFocus } from "../common/dialog-focus.ts";
import { writerFocusTarget } from "../common/writer-focus.ts";

function avatar(person: PresencePeer): HTMLElement {
  const element = document.createElement("span");
  element.className = "person-avatar";
  element.style.setProperty("--size", "18px");
  element.style.setProperty("--presence", person.color);
  element.setAttribute("aria-hidden", "true");
  element.textContent = person.name.trim().split(/\s+/u).slice(0, 2)
    .map(word => Array.from(word)[0]).join("").toUpperCase();
  return element;
}

export function mountSharedPopover(ports: SharedPopoverPorts) {
  const pill = document.createElement("button");
  pill.id = "shared-pill";
  pill.type = "button";
  pill.className = "btn shared-trigger";
  pill.setAttribute("aria-haspopup", "dialog");
  pill.setAttribute("aria-expanded", "false");
  pill.setAttribute("aria-controls", "shared-popover");
  pill.innerHTML = '<span class="tally-dot" aria-hidden="true"></span> Shared';
  const dot = pill.firstElementChild as HTMLElement;
  const avatars = document.createElement("span");
  avatars.className = "shared-avatars";
  avatars.hidden = true;

  const panel = document.createElement("section");
  panel.id = "shared-popover";
  panel.setAttribute("popover", "auto");
  panel.setAttribute("role", "dialog");
  panel.setAttribute("aria-labelledby", "shared-popover-title");
  panel.className = "modal-panel sharing-details";
  panel.innerHTML = `
    <div class="modal-header"><h2 id="shared-popover-title">Shared</h2><button type="button" class="btn" data-sharing="close">Close</button></div>
    <div data-shared-context>
    <p class="modal-hint" data-connection></p>
    <section aria-labelledby="shared-here-title">
      <h3 id="shared-here-title">Here now</h3>
      <div data-here-now></div>
    </section>
    <div class="menu-group">
      <button type="button" class="mi" data-sharing="copy" aria-describedby="shared-copy-hint">Copy link</button>
      <p class="modal-hint" id="shared-copy-hint" hidden>Use Reset link to create a copyable link on this computer.</p>
      <button type="button" class="mi" data-sharing="reset">Reset link</button>
      <button type="button" class="mi" data-sharing="password">Require a password</button>
      <button type="button" class="mi mi-switch" role="switch" aria-checked="false" data-sharing="naming" hidden><span class="mi-text">Editors can name versions</span><span class="mi-switch-track" aria-hidden="true"><span class="mi-switch-thumb"></span></span></button>
      <button type="button" class="mi" data-sharing="promote" hidden>Manage sharing on this computer</button>
      <a class="mi" data-sharing="desktop-handoff" rel="noreferrer" hidden>Open in the desktop app</a>
      <p class="modal-hint" id="shared-local-edits" hidden>Edits kept on this device cannot sync with Viewer access. Use Save a copy… to keep them in a separate script.</p>
      <button type="button" class="mi" data-sharing="save">Save a copy…</button>
      <button type="button" class="mi" data-sharing="leave">Leave</button>
      <button type="button" class="mi" data-sharing="stop" aria-describedby="shared-stop-hint">Stop sharing</button>
      <p class="modal-hint" id="shared-stop-hint" hidden>Connect to the relay to stop sharing.</p>
    </div>
    </div>
    <p class="modal-hint" role="status"></p>
    <div data-sharing-people></div>`;
  function part(selector: string): HTMLElement {
    const element = panel.querySelector<HTMLElement>(selector);
    if (!element) throw new Error("Missing shared popover element " + selector);
    return element;
  }
  const button = (action: string) => part(`[data-sharing="${action}"]`) as HTMLButtonElement;
  const connection = part("[data-connection]");
  const status = part("[role=status]");
  const title = part("#shared-popover-title");
  const context = part("[data-shared-context]");
  const sharingPeople = mountSharingPeople(part("[data-sharing-people]"), ports, button("naming"));
  const copyHint = part("#shared-copy-hint");
  const localEdits = part("#shared-local-edits");
  const stopHint = part("#shared-stop-hint");
  const desktopHandoff = part('[data-sharing="desktop-handoff"]') as HTMLAnchorElement;
  const here = part("[data-here-now]");
  const hereSection = part('section[aria-labelledby="shared-here-title"]');
  hereSection.hidden = true;
  Object.assign(here.style, { maxHeight: "11rem", overflow: "auto" });
  const empty = document.createElement("p");
  empty.className = "modal-hint";
  empty.textContent = "No other people are here.";
  here.append(empty);
  const people = new Map<number, { button: HTMLButtonElement; top: HTMLButtonElement; person: PresencePeer }>();
  let lastPeers: readonly PresencePeer[] | undefined;
  let disposed = false;
  let busy = false;
  let wasOwner = false;
  let refreshNewOwner = false;
  let hasAccountScope = false;
  let promotionAvailable = false;
  let opening = 0;
  let trigger: Element | null = null;
  const blocked = new Set<Element>();
  let passwordDialog: ReturnType<typeof mountPasswordDialog> | undefined;
  let jumpHighlight: Animation | undefined;

  function setModal(modal: boolean): void {
    if (modal) {
      panel.setAttribute("aria-modal", "true");
      for (const sibling of document.body.children) {
        if (sibling === panel || sibling.hasAttribute("inert")) continue;
        sibling.setAttribute("inert", "");
        blocked.add(sibling);
      }
    } else {
      panel.removeAttribute("aria-modal");
      for (const sibling of blocked) sibling.removeAttribute("inert");
      blocked.clear();
    }
  }

  function close(): void {
    if (!panel.matches(":popover-open")) return;
    panel.hidePopover();
    setModal(false);
    pill.setAttribute("aria-expanded", "false");
    restoreDialogFocus(document, trigger);
    trigger = null;
  }

  function syncPillLabel(): void {
    const count = lastPeers?.length ?? 0;
    const label = "Shared · " + connection.textContent + (count ? " · " + count + " here now" : "");
    if (pill.getAttribute("aria-label") !== label) pill.setAttribute("aria-label", label);
  }

  function jump(person: PresencePeer | undefined): void {
    if (!person?.beat || !person.side || !ports.document.numbering().beats[person.beat]) return;
    close();
    const target = ports.revealBeat(person.beat, person.side);
    if (!target) return;
    jumpHighlight?.cancel();
    jumpHighlight = target.animate?.([
      { outline: "2px solid var(--visual)", outlineOffset: "2px" },
      { outline: "2px solid var(--visual)", outlineOffset: "2px" }
    ], { id: "presence-jump", duration: 1100 });
  }

  function avatarFallback(at: number): HTMLElement | null {
    if (!document.querySelector("#writer:not([hidden])")) return pill;
    const icons = Array.from(avatars.querySelectorAll<HTMLButtonElement>(".shared-avatar-jump:not(:disabled)"));
    const after = icons.find(icon => Array.prototype.indexOf.call(avatars.children, icon) >= at);
    return after ?? icons.at(-1) ?? writerFocusTarget(document);
  }

  function syncPeople(online: boolean, beatsChanged = false): void {
    const peers = online ? ports.presence.peers() : undefined;
    if (lastPeers === peers && (!beatsChanged || !peers?.length)) return;
    const previous = lastPeers ?? [];
    lastPeers = peers;
    const hidden = !online;
    if (hidden) {
      jumpHighlight?.cancel();
      jumpHighlight = undefined;
    }
    if (hereSection.hidden !== hidden) hereSection.hidden = hidden;
    const current = peers ?? [];
    const beats = current.length ? ports.document.numbering().beats : null;
    const focused = here.contains(document.activeElement) ? document.activeElement : null;
    const active = document.activeElement;
    const focusedAvatar = active instanceof window.HTMLButtonElement && avatars.contains(active) ? active : null;
    const focusedAt = focusedAvatar ? Array.prototype.indexOf.call(avatars.children, focusedAvatar) : -1;
    const shown = current.slice(0, 3);
    const topButtons: HTMLButtonElement[] = [];
    for (const [id, entry] of people) {
      if (current.some(person => person.clientId === id)) continue;
      entry.button.remove();
      people.delete(id);
    }
    for (const person of current) {
      let entry = people.get(person.clientId);
      if (!entry) {
        const button = document.createElement("button");
        button.type = "button";
        button.className = "mi";
        const top = document.createElement("button");
        top.type = "button";
        top.className = "shared-avatar-jump";
        top.onmousedown = event => { if (event.button === 0) event.preventDefault(); };
        top.onclick = button.onclick = () => jump(people.get(person.clientId)?.person);
        entry = { button, top, person };
        people.set(person.clientId, entry);
        here.append(button);
      }
      if (entry.person.name !== person.name || entry.person.color !== person.color || !entry.button.firstChild) {
        entry.button.replaceChildren(avatar(person), person.name);
        entry.top.replaceChildren(avatar(person));
      }
      entry.person = person;
      const disabled = !person.beat || !person.side || !beats?.[person.beat];
      if (entry.button.disabled !== disabled) entry.button.disabled = entry.top.disabled = disabled;
      const label = disabled ? person.name + " · No beat selected" : "Jump to " + person.name;
      if (entry.top.title !== label) {
        for (const control of [entry.top, entry.button]) {
          control.title = label;
          control.setAttribute("aria-label", label);
        }
      }
      if (topButtons.length < shown.length) topButtons.push(entry.top);
    }
    if (previous.length !== current.length || shown.some((person, i) => previous[i]?.clientId !== person.clientId)) {
      avatars.replaceChildren(...topButtons);
      if (current.length > shown.length) avatars.append("+" + (current.length - shown.length));
      avatars.hidden = current.length === 0;
      empty.hidden = current.length > 0;
      syncPillLabel();
    }
    if (focusedAvatar) {
      const next = focusedAvatar.isConnected && !focusedAvatar.disabled ? focusedAvatar : avatarFallback(focusedAt);
      if (next && document.activeElement !== next) next.focus({ preventScroll: true });
    }
    if (focused && (hidden || !focused.isConnected || focused.matches(":disabled")) && panel.matches(":popover-open")) {
      const next = here.querySelector<HTMLButtonElement>("button:not(:disabled)");
      (hidden ? button("close") : next ?? button("close")).focus();
    }
  }

  function sync(): void {
    if (disposed) return;
    const snapshot = ports.collaboration.snapshot();
    if (context.hidden === snapshot.active) {
      context.hidden = status.hidden = !snapshot.active;
      title.textContent = snapshot.active ? "Shared" : "Sharing & people";
    }
    if (!snapshot.active) {
      const hadFocus = pill === document.activeElement || avatars.contains(document.activeElement) || panel.contains(document.activeElement);
      syncPeople(false);
      wasOwner = refreshNewOwner = false;
      opening++;
      passwordDialog?.dispose();
      pill.remove();
      avatars.remove();
      button("naming").hidden = true;
      sharingPeople.show(hasAccountScope);
      if (hasAccountScope) return;
      close();
      panel.remove();
      if (hadFocus && (document.activeElement === pill || document.activeElement === document.body)) {
        restoreDialogFocus(document, null);
      }
      return;
    }
    const anchor = document.getElementById("present-split");
    if (!pill.isConnected && anchor) {
      anchor.before(pill, avatars);
      if (!panel.isConnected) document.body.append(panel);
    }
    const online = snapshot.relay.connected && snapshot.relay.firstSyncDone;
    const summary = snapshot.refusal ? "Access removed · local work kept" : online ? "Connected" : "Offline";
    dot.style.backgroundColor = online ? "var(--ok)" : "currentColor";
    const membership = ports.membership();
    connection.textContent = membership?.role === "viewer" ? `Viewer (read-only) · ${summary}`
      : membership?.accountEditor ? `Editor · ${summary}` : summary;
    localEdits.hidden = membership?.role !== "viewer" || !membership.localOnlyEdits;
    if (localEdits.hidden) button("save").removeAttribute("aria-describedby");
    else button("save").setAttribute("aria-describedby", localEdits.id);
    syncPeople(online && !snapshot.refusal && !snapshot.mergeTooLarge);
    syncPillLabel();
    const focused = panel.contains(document.activeElement) ? document.activeElement : null;
    const owner = membership?.role === "owner" && !snapshot.refusal;
    if (!owner) refreshNewOwner = false;
    else if (!wasOwner && panel.matches(":popover-open")) refreshNewOwner = true;
    wasOwner = owner;
    if (!owner) passwordDialog?.dispose();
    sharingPeople.show(owner || hasAccountScope, owner);
    for (const action of ["reset", "password", "stop"]) button(action).hidden = !owner;
    const editor = membership?.role === "guest" && !snapshot.refusal;
    button("copy").hidden = !owner && !editor;
    button("password").textContent = membership?.passwordRequired ? "Change password…" : "Require a password";
    const naming = button("naming");
    naming.hidden = !owner || membership?.editorsCanName === undefined;
    naming.setAttribute("aria-checked", String(!!membership?.editorsCanName));
    naming.disabled = busy || !online;
    button("promote").hidden = membership?.role !== "guest" || !promotionAvailable || !!snapshot.refusal;
    const desktopHref = ports.desktopHandoff();
    if (desktopHref) desktopHandoff.href = desktopHref;
    else desktopHandoff.removeAttribute("href");
    desktopHandoff.hidden = !desktopHref;
    copyHint.hidden = !owner || !!membership?.link;
    stopHint.hidden = !owner || online;
    button("copy").disabled = busy || !!snapshot.refusal || (editor ? !online : !membership?.link);
    button("reset").disabled = busy || !online;
    button("password").disabled = busy || !online;
    button("stop").disabled = busy || !online;
    button("promote").disabled = busy;
    button("leave").disabled = busy;
    button("save").disabled = busy;
    if (focused?.closest("[hidden], :disabled") && panel.matches(":popover-open")) button("close").focus();
    if (refreshNewOwner && online && !busy) {
      refreshNewOwner = false;
      refreshOwner();
    }
  }

  async function run(work: () => Promise<void>, failure: string): Promise<void> {
    if (busy) return;
    busy = true;
    status.textContent = "";
    sync();
    try { await work(); }
    catch { status.textContent = failure; }
    finally { busy = false; sync(); }
  }

  function refreshOwner(): void {
    void run(async () => {
      try { await ports.manage("check-link"); }
      finally { await ports.manage("check-naming").catch(() => {}); }
    }, "Could not check the guest link.");
  }

  function position(): void {
    setModal(window.innerWidth <= 760);
    const anchor = (pill.isConnected ? pill : document.getElementById("btn-file") ?? panel).getBoundingClientRect();
    panel.style.setProperty("--sharing-left", Math.max(8, Math.min(anchor.right - panel.offsetWidth, window.innerWidth - panel.offsetWidth - 8)) + "px");
    panel.style.setProperty("--sharing-top", Math.min(anchor.bottom + 8, Math.max(8, window.innerHeight - panel.offsetHeight - 8)) + "px");
  }

  function open(): void {
    hasAccountScope = ports.ownership.accountScopeAvailable();
    sync();
    const active = ports.collaboration.snapshot().active;
    if (!active && hasAccountScope && !panel.isConnected) document.body.append(panel);
    if (!panel.isConnected || panel.matches(":popover-open")) return;
    const generation = ++opening;
    promotionAvailable = false;
    status.textContent = "";
    trigger = document.activeElement;
    panel.showPopover(trigger === pill ? { source: pill } : undefined);
    pill.setAttribute("aria-expanded", "true");
    position();
    button("close").focus();
    sync();
    if (!active) { sharingPeople.open(); return; }
    if (ports.membership()?.role === "owner" && ports.collaboration.snapshot().relay.connected) {
      refreshOwner();
    } else {
      void ports.canManage().then(available => {
        if (generation !== opening) return;
        promotionAvailable = available;
        sync();
      }, () => {});
    }
  }

  panel.addEventListener("beforetoggle", event => {
    const open = (event as ToggleEvent).newState === "open";
    pill.setAttribute("aria-expanded", String(open));
    if (!open) { setModal(false); sharingPeople.close(); }
  });
  panel.addEventListener("keydown", event => handleDialogKey(event, panel, close));
  const resize = () => { if (panel.matches(":popover-open")) position(); };
  window.addEventListener("resize", resize);
  pill.onclick = () => {
    if (panel.matches(":popover-open")) close();
    else {
      pill.focus();
      ports.open();
    }
  };
  button("close").onclick = close;
  button("save").onclick = () => { close(); ports.saveCopy(); };
  button("leave").onclick = () => {
    if (busy) return;
    close();
    void run(ports.leave, "Could not leave the shared script.");
  };
  button("copy").onclick = () => {
    if (button("copy").disabled) return;
    void run(async () => {
      const role = ports.membership()?.role;
      const editor = role === "guest";
      let stopped: "missing" | "withdrawn" | undefined;
      async function readLink(): Promise<string> {
        if (!editor && ports.collaboration.snapshot().relay.connected) await ports.manage("check-link");
        const link = editor ? await ports.inviteLink() : ports.membership()?.link;
        const { active, refusal } = ports.collaboration.snapshot();
        if (disposed || !active || refusal || ports.membership()?.role !== role) stopped = "withdrawn";
        else if (!link) stopped = "missing";
        if (stopped || !link) throw new Error("There is no link to copy.");
        return link;
      }
      try { await ports.copy(readLink()); }
      catch (error) {
        if (!stopped) throw error;
        if (editor && stopped === "missing") {
          status.textContent = "The link isn’t available yet. Ask the owner to open the Shared menu, then try again.";
        }
        return;
      }
      status.textContent = "Link copied.";
    }, "Could not copy the link.");
  };
  button("reset").onclick = () => {
    void run(async () => {
      await ports.manage("reset");
      status.textContent = "Guest link reset.";
    }, "Could not reset the guest link.");
  };
  button("password").onclick = () => {
    if (button("password").disabled) return;
    const required = ports.membership()?.passwordRequired;
    close();
    passwordDialog?.dispose();
    const title = required ? "Change password" : "Require a password";
    passwordDialog = mountPasswordDialog({
      title, submit: required ? "Save password" : "Require password",
      async save(password) { await ports.manage("set-password", password); return null; },
      ...(required && { async remove() { await ports.manage("remove-password"); return null; } })
    });
  };
  button("naming").onclick = () => {
    if (button("naming").disabled) return;
    const allow = !ports.membership()?.editorsCanName;
    void run(async () => {
      await ports.manage(allow ? "allow-naming" : "forbid-naming");
      status.textContent = allow ? "Editors can now name versions." : "Only owners can name versions now.";
    }, "Could not change who can name versions.");
  };
  button("promote").onclick = () => {
    void run(() => ports.manage("promote"), "Could not manage sharing on this computer. Check the relay setup and try again.");
  };
  button("stop").onclick = () => {
    if (button("stop").disabled || !ports.confirm("This will end sharing for everyone. Your work will stay on this device. Stop sharing?")) return;
    void run(async () => {
      await ports.manage("stop");
      if (ports.collaboration.snapshot().active) return;
      close();
      ports.stopped();
    }, "Could not stop sharing. Check the relay connection and try again.");
  };
  const unsubscribe = ports.collaboration.onChange(sync);
  function syncOnlinePeople(beatsChanged = false): void {
    const { active, relay, refusal, mergeTooLarge } = ports.collaboration.snapshot();
    syncPeople(active && relay.connected && relay.firstSyncDone && !refusal && !mergeTooLarge, beatsChanged);
  }
  const unsubscribePeople = ports.presence.onChange(syncOnlinePeople);
  const unsubscribeBeats = ports.document.onChange(({ changes }) => {
    if (changes.whole || changes.rowsRemoved.length || changes.rowsInserted.length) syncOnlinePeople(true);
  });
  sync();
  return {
    open,
    dispose() {
      disposed = true;
      unsubscribe();
      unsubscribePeople();
      unsubscribeBeats();
      window.removeEventListener("resize", resize);
      passwordDialog?.dispose();
      jumpHighlight?.cancel();
      close();
      panel.remove();
      pill.remove();
      avatars.remove();
    }
  };
}
