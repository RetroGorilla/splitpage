import type { Notice, NoticeChoice, NoticeKind, NoticePort } from "../../application/effects/ports.ts";

type Toast = HTMLElement & { dismiss: () => void; refresh: () => void };

const QUICK_MS = 2600;
const ACTION_MS = 6000;
const LEAVE_MS = 220;

export function createToasts(window: Window): NoticePort & { showAdvisory: (message: string) => void } {
  const document = window.document;
  const repeated = new Map<string, Toast>();
  let placedAt = 0;
  let advisory: Toast | undefined;

  function restoreFocus(origin: HTMLElement | null): void {
    const scope = document.querySelector<HTMLElement>('.modal-backdrop:not([hidden]), #cmdk:not([hidden])') ||
      document.querySelector<HTMLElement>('#prompter:not([hidden]), #writer:not([hidden])');
    const available = (el: HTMLElement | null): el is HTMLElement => {
      if (!el?.isConnected || el === document.body || el.closest('[hidden], [inert], .is-leaving') || el.matches(':disabled')) return false;
      for (let parent: HTMLElement | null = el; parent; parent = parent.parentElement) {
        const style = window.getComputedStyle(parent);
        if (style.display === "none" || style.visibility === "hidden" || style.visibility === "collapse") return false;
      }
      return true;
    };
    const candidates = [origin, ...(scope || document).querySelectorAll<HTMLElement>(
      'button:not([disabled]), input:not([disabled]), textarea, select, a[href], [contenteditable="true"], [tabindex="0"]')];
    const back = candidates.find(el => available(el) && (!scope || scope.contains(el)));
    back?.focus({ preventScroll: true });
  }

  // why: the end also moves when a font loads or the window shrinks, so only a list scrolled back up is left alone
  function following(host: HTMLElement): boolean {
    return host.scrollTop >= placedAt || host.scrollTop + host.clientHeight >= host.scrollHeight - 1;
  }

  function add(message: string, kind: NoticeKind | undefined, sticky: boolean | undefined,
    actions: readonly NoticeChoice[] = [], onDismiss?: (byUser: boolean) => void, atStart = false): Toast {
    const host = document.getElementById("toast-host") as HTMLElement;
    const origin = document.activeElement as HTMLElement | null;
    const el = document.createElement("div") as unknown as Toast;
    el.className = "toast" + (kind ? " " + kind : "") + (sticky ? " is-sticky" : "") + (actions.length ? " has-action" : "") + (actions.length > 1 ? " has-choices" : "");
    el.textContent = message;
    const announcement = document.createElement("span");
    announcement.textContent = message;
    let leaving = false;
    let timer: number | undefined;
    const dismiss = (byUser = false): void => {
      if (leaving) return;
      leaving = true;
      onDismiss?.(byUser);
      window.clearTimeout(timer);
      el.classList.add("is-leaving");
      window.setTimeout(() => {
        const ownedFocus = el.contains(document.activeElement);
        const followed = following(host);
        el.remove();
        // why: a shorter list pulls the scroll back, which must not read as someone scrolling up
        if (followed) placedAt = host.scrollTop;
        announcement.remove();
        if (ownedFocus) restoreFocus(origin);
      }, LEAVE_MS);
    };
    const buttons = actions.length > 1 ? el.appendChild(document.createElement("div")) : el;
    if (buttons !== el) buttons.className = "toast-actions";
    for (const action of actions) {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "toast-action";
      button.textContent = action.label;
      button.addEventListener("click", () => {
        if (leaving) return;
        dismiss();
        action.run();
      });
      buttons.appendChild(button);
    }
    const close = document.createElement("button");
    close.type = "button";
    close.className = "toast-dismiss";
    close.setAttribute("aria-label", "Dismiss");
    close.innerHTML = '<svg aria-hidden="true" focusable="false"><use href="#i-close"/></svg>';
    close.addEventListener("click", () => { dismiss(true); });
    el.appendChild(close);
    el.dismiss = dismiss;
    el.refresh = () => {
      if (leaving) return;
      const focused = el.contains(document.activeElement) ? document.activeElement as HTMLElement : null;
      const followed = following(host);
      if (atStart) {
        if (host.firstElementChild !== el) host.prepend(el);
      } else if (host.lastElementChild !== el) {
        host.appendChild(el);
        focused?.focus({ preventScroll: true });
      }
      if (followed) {
        host.scrollTop = host.scrollHeight;
        placedAt = host.scrollTop;
      }
      window.clearTimeout(timer);
      if (!sticky) timer = window.setTimeout(dismiss, actions.length ? ACTION_MS : QUICK_MS);
    };
    document.getElementById(kind === "error" ? "toast-alert" : "toast-status")?.appendChild(announcement);
    el.refresh();
    return el;
  }

  function show(message: string, kind?: NoticeKind, sticky?: boolean): Notice {
    const key = JSON.stringify([message, kind || "", !!sticky]);
    const existing = repeated.get(key);
    if (existing?.isConnected && !existing.classList.contains("is-leaving")) {
      existing.refresh();
      return existing;
    }
    const el = add(message, kind, sticky, undefined, () => {
      if (repeated.get(key) === el) repeated.delete(key);
    });
    repeated.set(key, el);
    return el;
  }

  const showAction: NoticePort["showAction"] = (message, kind, label, onAction, sticky, also, onUserDismiss) =>
    add(message, kind, sticky, [{ label, run: onAction }, ...(also ? [also] : [])], byUser => { if (byUser) onUserDismiss?.(); });

  function showAdvisory(message: string): void {
    advisory?.dismiss();
    advisory = add(message, "warn", false, [], () => { advisory = undefined; }, true);
  }

  return { show, showAction, showAdvisory };
}
