export interface ShareHost {
  readonly origin: string;
  readonly deployment: string;
  readonly accountId: string;
  readonly deviceId: string;
}

export interface ShareHostScope {
  readonly address: string;
  readonly deployment: string;
}

export interface ShareCapabilityPorts {
  readonly desktop: () => boolean;
  readonly scope: () => ShareHostScope | null;
  readonly check: (scope: ShareHostScope) => Promise<ShareHost | null>;
  readonly changed: () => void;
}

export function sameShareHost(a: ShareHost | null, b: ShareHost | null): boolean {
  return a === b || (!!a && !!b && a.origin === b.origin && a.deployment === b.deployment &&
    a.accountId === b.accountId && a.deviceId === b.deviceId);
}

export function shareHostIdentity(host: ShareHost | null): string {
  return host ? [host.origin, host.deployment, host.accountId, host.deviceId].join("\n") : "desktop";
}

export function createShareCapability(ports: ShareCapabilityPorts) {
  let host: ShareHost | null = null;
  let generation = 0;

  async function refresh(): Promise<void> {
    const mine = ++generation;
    const scope = ports.desktop() ? null : ports.scope();
    let next: ShareHost | null;
    try { next = scope ? await ports.check(scope) : null; } catch { next = null; }
    if (mine !== generation || sameShareHost(host, next)) return;
    host = next;
    ports.changed();
  }

  return {
    available: () => ports.desktop() || host !== null,
    host: () => ports.desktop() ? null : host,
    refresh
  };
}
