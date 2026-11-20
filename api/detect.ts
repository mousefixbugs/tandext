import type { IncomingMessage, ServerResponse } from "node:http";
import { handleDetect } from "../src/lib/text-api.server";

export const config = { maxDuration: 60 };

export default async function detect(req: IncomingMessage & { body?: unknown }, res: ServerResponse) {
  const { toWebRequest, sendResponse } = await import("../src/lib/vercel-http.server");
  const request = toWebRequest(req, "/api/detect");
  await sendResponse(res, await handleDetect(request, process.env['HF_TOKEN']));
}