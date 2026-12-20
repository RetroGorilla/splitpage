let PAGE_SHELL: string;
let appScript: ChildNode[] = [];

const CLOSE_SCRIPT = "<" + "/script>";
const STATE_TAG = '<script id="state-data" type="application/json">';
const APP_TAG = '<script id="app-logic">';

export function capturePageShell(): void {
  const state = document.getElementById("state-data");
  const app = document.getElementById("app-logic");
  const seed = state ? Array.from(state.childNodes) : [];
  appScript = app ? Array.from(app.childNodes) : [];
  // why: The running page already holds the program text, and publishing always supplies fresh document data.
  state?.replaceChildren();
  app?.replaceChildren();
  try {
    PAGE_SHELL = "<!doctype html>" + document.documentElement.outerHTML;
  } finally {
    app?.replaceChildren(...appScript);
    state?.replaceChildren(...seed);
  }
}

export function defaultState() {
  try {
    return JSON.parse((document.getElementById("state-data") as HTMLElement).textContent as string);
  } catch (e) {
    return { title: "Untitled Script", rows: [] };
  }
}

export function buildPublishHtml(stateJson: unknown) {
  const start = PAGE_SHELL.indexOf(STATE_TAG + CLOSE_SCRIPT);
  if (start === -1) throw new Error("state-data anchor missing from the page shell");
  const openEnd = start + STATE_TAG.length;
  const appStart = PAGE_SHELL.indexOf(APP_TAG + CLOSE_SCRIPT, openEnd);
  if (appStart === -1) throw new Error("app-logic anchor missing from the page shell");
  const appEnd = appStart + APP_TAG.length;
  const safeJson = String(stateJson).replace(/</g, "\\u003c");
  const program = appScript.map(node => node.textContent).join("");
  return PAGE_SHELL.slice(0, openEnd) + "\n" + safeJson + "\n" +
    PAGE_SHELL.slice(openEnd, appEnd) + program + PAGE_SHELL.slice(appEnd);
}

