import { isSharedScriptId } from "./shared-script.ts";

export async function joinHttp(send: () => Promise<Response>) {
  try {
    const response = await send();
    if (response.status >= 500) return { kind: "temporary" } as const;
    return response.ok ? { kind: "ok", response } as const : { kind: "refused", response } as const;
  } catch {
    return { kind: "temporary" } as const;
  }
}

export async function readJoinDeployment(send: () => Promise<Response>) {
  const result = await joinHttp(send);
  if (result.kind !== "ok") return { kind: result.kind } as const;
  const deployment = result.response.headers.get("Splitpage-Deployment");
  return isSharedScriptId(deployment) ? { kind: "deployment", deployment } as const : { kind: "refused" } as const;
}
