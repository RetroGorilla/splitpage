import type { IncomingMessage } from "node:http";

export class RequestError extends Error {
  readonly status: number;

  constructor(status: number) {
    super();
    this.status = status;
  }
}

export async function body(request: IncomingMessage, limit: number): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request.iterator({ destroyOnReturn: false }) as AsyncIterable<Buffer>) {
    size += chunk.length;
    if (size > limit) throw new RequestError(413);
    chunks.push(chunk);
  }
  return Buffer.concat(chunks, size);
}

export async function readJsonBody(request: IncomingMessage): Promise<unknown> {
  const raw = await body(request, 2048);
  try { return JSON.parse(raw.toString("utf8")); }
  catch { throw new RequestError(400); }
}
