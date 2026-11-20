import type { IncomingMessage, ServerResponse } from "node:http";

export function toWebRequest(req: IncomingMessage & { body?: unknown }, path: string): Request {
  const headers = new Headers();
  for (const [key, value] of Object.entries(req.headers)) {
    if (typeof value === "string") headers.set(key, value);
    else if (value) headers.set(key, value.join(", "));
  }
  const protocol = headers.get("x-forwarded-proto") === "http" ? "http" : "https";
  const url = `${protocol}://${headers.get("host") ?? "localhost"}${path}`;
  const method = req.method ?? "GET";
  return new Request(url, { method, headers, ...(method === "GET" || method === "HEAD" ? {} : { body: typeof req.body === "string" ? req.body : JSON.stringify(req.body ?? null) }) });
}

export async function sendResponse(res: ServerResponse, response: Response) {
  res.statusCode = response.status;
  response.headers.forEach((value, key) => res.setHeader(key, value));
  res.end(await response.text());
}