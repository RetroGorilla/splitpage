const VERSION_ID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

export function sharedHistoryHttp(origin: string, script: string, token: string) {
  const path = "/api/scripts/" + encodeURIComponent(script);
  const history = "/history/v1";

  async function request(suffix: string, signal: AbortSignal, name?: string | null): Promise<Response> {
    const response = await fetch(new URL(path + suffix, origin), {
      headers: { Authorization: "Bearer " + token, ...(name !== undefined && { "Content-Type": "application/json" }) },
      ...(name !== undefined && { method: "PUT", body: JSON.stringify(name) }),
      cache: "no-store",
      credentials: "omit",
      redirect: "error",
      signal: AbortSignal.any([signal, AbortSignal.timeout(30_000)])
    });
    if (response.ok) return response;
    await response.body?.cancel();
    throw new Error("Could not access shared versions.");
  }

  return {
    async list(signal: AbortSignal) {
      const result: { cuts?: unknown; canName?: unknown } | null = await (await request(history, signal)).json();
      if (!Array.isArray(result?.cuts) || typeof result.canName !== "boolean") throw new Error("Invalid versions list.");
      const cuts = result.cuts.map((entry: {
        id?: unknown; sequence?: unknown; createdAt?: unknown; editors?: unknown; kind?: unknown; name?: unknown;
      }) => {
        if (!entry || typeof entry.createdAt !== "number" || !Number.isFinite(new Date(entry.createdAt).getTime()) ||
            !Array.isArray(entry.editors) || !entry.editors.every(name => typeof name === "string") ||
            (entry.name !== null && typeof entry.name !== "string")) {
          throw new Error("Invalid version entry.");
        }
        const { kind, name, editors, id, sequence } = entry;
        const common = { at: entry.createdAt, names: editors as string[], name };
        if (kind === "legacy" && typeof id === "string" && VERSION_ID.test(id)) return { ...common, id, kind } as const;
        if ((kind === "store" || kind === "reconnect") && typeof sequence === "number" &&
            Number.isSafeInteger(sequence) && sequence > 0) return { ...common, id: String(sequence), sequence, kind } as const;
        throw new Error("Invalid version entry.");
      });
      return { canName: result.canName, cuts };
    },
    async readLegacy(id: string, signal: AbortSignal) {
      if (!VERSION_ID.test(id)) throw new Error("Invalid version.");
      return new Uint8Array(await (await request("/versions/" + id, signal)).arrayBuffer());
    },
    async read(sequence: number, signal: AbortSignal) {
      return new Uint8Array(await (await request(history + "/" + sequence, signal)).arrayBuffer());
    },
    async name(sequence: number, name: string | null, signal: AbortSignal) {
      await request(history + "/" + sequence + "/name", signal, name);
    }
  };
}
