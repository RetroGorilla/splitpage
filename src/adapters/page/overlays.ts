export function dialogShown(): boolean {
  return document.querySelector('.modal-backdrop:not([hidden]), dialog[open], [popover][aria-modal="true"]') !== null;
}

export function newTabShown(): boolean {
  return document.querySelector("#newtab-page:not([hidden])") !== null;
}

export function launcherShown(): boolean {
  return document.querySelector(".cmdk-backdrop:not([hidden])") !== null;
}
