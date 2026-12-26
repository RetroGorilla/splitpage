export function dialogShown(): boolean {
  return document.querySelector('.modal-backdrop:not([hidden]), dialog[open], [popover][aria-modal="true"]') !== null;
}

export function newTabShown(): boolean {
  return document.querySelector("#newtab-page:not([hidden])") !== null;
}

export function launcherShown(): boolean {
  const launcher = document.getElementById("cmdk");
  if (launcher) return launcher.matches(".cmdk-backdrop:not([hidden])");
  return document.querySelector(".cmdk-backdrop:not([hidden])") !== null;
}
