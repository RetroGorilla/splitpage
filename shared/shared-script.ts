export interface SharedScriptIdentity {
  readonly deployment: string;
  readonly script: string;
}

export interface SharedScriptCatalogueEntry extends SharedScriptIdentity {
  readonly relayUrl: string;
  readonly title: string;
  readonly at: number;
}

const SHARED_SCRIPT_ID = /^[A-Za-z0-9_-]{1,64}(?![\s\S])/;
const MAX_HANDOFF_QUERY_LENGTH = "/?deployment=&script=".length + 2 * 64;
export const DESKTOP_HANDOFF_SCHEME = "splitpage";
export const DEV_DESKTOP_HANDOFF_SCHEME = "splitpage-dev";

export function desktopHandoffScheme(packaged: boolean, productName: string) {
  return packaged && productName === "Splitpage" ? DESKTOP_HANDOFF_SCHEME : DEV_DESKTOP_HANDOFF_SCHEME;
}

export function isSharedScriptId(value: unknown): value is string {
  return typeof value === "string" && SHARED_SCRIPT_ID.test(value);
}

export function isDesktopHandoffArgument(value: string): boolean {
  return /^\s*splitpage(?:-dev)?:/i.test(value);
}

export function readDesktopHandoff(args: readonly string[], scheme: typeof DESKTOP_HANDOFF_SCHEME | typeof DEV_DESKTOP_HANDOFF_SCHEME): SharedScriptIdentity | null {
  const links = args.filter(isDesktopHandoffArgument);
  if (links.length !== 1) return null;
  const [link] = links;
  const prefix = `${scheme}://open`;
  if (!link || link.length > prefix.length + MAX_HANDOFF_QUERY_LENGTH || !link.startsWith(prefix)) return null;
  const suffix = link.slice(prefix.length);
  const query = suffix.startsWith("/?") ? suffix.slice(2) : suffix.startsWith("?") ? suffix.slice(1) : null;
  if (query === null) return null;
  const fields = query.split("&");
  if (fields.length !== 2) return null;
  const ids: Partial<Record<keyof SharedScriptIdentity, string>> = {};
  for (const field of fields) {
    const [key, id, extra] = field.split("=");
    if ((key !== "deployment" && key !== "script") || ids[key] !== undefined || extra !== undefined || !isSharedScriptId(id)) return null;
    ids[key] = id;
  }
  return readSharedScriptIdentity(ids);
}

export function desktopHandoffHref(identity: SharedScriptIdentity): string | null {
  const ids = readSharedScriptIdentity(identity);
  return ids ? `${DESKTOP_HANDOFF_SCHEME}://open?deployment=${ids.deployment}&script=${ids.script}` : null;
}

export function sharedScriptKey({ deployment, script }: SharedScriptIdentity): string {
  return `${deployment}/${script}`;
}

export function readSharedScriptIdentity(raw: unknown): SharedScriptIdentity | null {
  if (!raw || typeof raw !== "object") return null;
  const { deployment, script } = raw as Partial<SharedScriptIdentity>;
  return isSharedScriptId(deployment) && isSharedScriptId(script)
    ? { deployment, script } : null;
}

export function readSharedScriptCatalogueEntry(raw: unknown): SharedScriptCatalogueEntry | null {
  const identity = readSharedScriptIdentity(raw);
  if (!identity) return null;
  const { relayUrl, title, at } = raw as Partial<SharedScriptCatalogueEntry>;
  if (typeof relayUrl !== "string" || typeof title !== "string" || typeof at !== "number" || !Number.isFinite(at)) return null;
  const endpoint = /^(?:wss:\/\/(?:[a-z0-9.-]+|\[[a-f0-9:.]+\])|ws:\/\/127\.0\.0\.1)(?::[0-9]{1,5})?\/(?![\s\S])/;
  if (!endpoint.test(relayUrl)) return null;
  return { ...identity, relayUrl, title: title.slice(0, 300), at };
}
