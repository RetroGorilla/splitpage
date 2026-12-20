const TOKEN = /^[A-Za-z0-9_-]{43}(?![\s\S])/;

export async function readInviteLinkToken(origin: string, script: string, token: string, signal: AbortSignal,
  request: typeof fetch = (...args) => fetch(...args)): Promise<string | null> {
  // why: browsers allow a clipboard write for about five seconds after the click, so the read must end sooner.
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(4000)]);
  const send = (method: "GET" | "HEAD") => request(new URL("/api/scripts/" + encodeURIComponent(script) + "/link", origin), {
    method, headers: { Authorization: "Bearer " + token }, cache: "no-store", credentials: "omit", redirect: "error",
    referrerPolicy: "no-referrer", signal: deadline
  });
  let response: Response;
  try { response = await send("GET"); }
  catch (error) {
    deadline.throwIfAborted();
    // why: an older relay refuses the preflight for GET but allows HEAD, so an answer here means it is reachable.
    await send("HEAD").catch(() => { throw error; });
    return null;
  }
  const json = response.headers.get("Content-Type")?.startsWith("application/json") === true;
  // why: an older relay answers this route with 401, and the current one refuses with 403.
  if (response.status === 404 || response.status === 401 || (response.ok && !json)) {
    await response.body?.cancel();
    return null;
  }
  if (!response.ok) throw new Error("The relay refused to share the link.");
  const data = await response.json() as { token?: unknown } | null;
  if (typeof data?.token !== "string" || !TOKEN.test(data.token)) throw new Error("Invalid relay invitation.");
  return data.token;
}
