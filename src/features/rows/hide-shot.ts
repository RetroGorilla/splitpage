import type { NoticePort } from "../../application/effects/ports.ts";
import type { ShotHiding, ShotRow } from "../../application/shot-hiding.ts";
import { escapeHtml } from "../../core/document/text-policy.ts";
import { cssAttr } from "../common/dom.ts";

interface HideShotPorts {
  readonly shots: Pick<ShotHiding, "on" | "set" | "expand" | "groups">;
  readonly notices: Pick<NoticePort, "show">;
  readonly switchButton: () => Element | null;
}

export interface HideShotControls {
  readonly updateSwitch: () => void;
  readonly set: (on: boolean) => void;
  readonly toggle: () => void;
  readonly expand: (idsAttr: string | null | undefined) => void;
  readonly renderGroups: <R extends ShotRow>(rows: readonly R[], rowRenderer: (row: R, index: number) => string) => string;
}

export function hiddenShotStripHtml(ids: readonly string[]): string {
  const count = ids.length;
  const label = count + " filmed beat" + (count === 1 ? "" : "s") + " hidden";
  return '<button type="button" class="hidden-shot-strip" data-action="expand-hidden-shot" data-ids="' +
    escapeHtml(ids.join(",")) + '" title="Click to show">' +
      '<span class="hidden-shot-label">' + escapeHtml(label) + '</span>' +
      '<span class="hidden-shot-hint">Click to show</span>' +
    '</button>';
}

export function mountHideShotSwitch(button: Element | null, toggle: () => void, refresh: () => void): () => void {
  if (!button) return () => {};
  const onClick = (): void => { toggle(); };
  const onBlur = (): void => { refresh(); };
  button.addEventListener("click", onClick);
  button.addEventListener("focusout", onBlur);
  return () => {
    button.removeEventListener("click", onClick);
    button.removeEventListener("focusout", onBlur);
  };
}

const OPENED_FROM_A_BEAT = "#comment-modal, .tag-field, #findbar, #cmdk";

export function followBeatInUse(doc: Document, use: (rowId: string | null) => void, inUse: () => string | null): () => void {
  let last: string | null = null;

  function shown(rowId: string | null): string | null {
    return rowId !== null && doc.querySelector('#rows > .row[data-id="' + cssAttr(rowId) + '"]') ? rowId : null;
  }

  function read(event: FocusEvent): void {
    // why: a window that loses focus sends focusout too, and the page still has its caret then
    const at = event.type === "focusout" && doc.activeElement === doc.body ? event.relatedTarget as Element | null : doc.activeElement;
    if (at?.closest(OPENED_FROM_A_BEAT)) {
      if (inUse() === null) use(shown(last));
      return;
    }
    // why: a click on the status button marks the beat Filmed, and that beat collapses without the button losing focus
    const row = at?.closest(".status-btn") ? null : at?.closest("#rows > .row")?.getAttribute("data-id") ?? null;
    if (row || at && at !== doc.body) last = row;
    use(row);
  }

  doc.addEventListener("focusin", read);
  doc.addEventListener("focusout", read);
  return () => {
    doc.removeEventListener("focusin", read);
    doc.removeEventListener("focusout", read);
  };
}

export function createHideShot(ports: HideShotPorts): HideShotControls {
  function updateSwitch(): void {
    const button = ports.switchButton();
    if (!button) return;
    button.setAttribute("aria-checked", ports.shots.on() ? "true" : "false");
  }

  function set(on: boolean): void {
    if (ports.shots.set(on)) updateSwitch();
  }

  return {
    updateSwitch,
    set,
    toggle: function () {
      set(!ports.shots.on());
      ports.notices.show(ports.shots.on()
        ? "Hiding filmed beats — collapsed into strips you can click open."
        : "Showing every beat again.", "ok");
    },
    expand: function (idsAttr) {
      if (!idsAttr) return;
      ports.shots.expand(idsAttr.split(","));
    },
    renderGroups: function (rows, rowRenderer) {
      return ports.shots.groups(rows).map(function (item) {
        return "strip" in item ? hiddenShotStripHtml(item.strip) : rowRenderer(item.row, item.index);
      }).join("");
    }
  };
}
