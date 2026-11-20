import type { IncomingMessage, ServerResponse } from "node:http";
import { handleHumanize } from "../src/lib/text-api.server";

export const config = { maxDuration: 60 };

export default async function humanize(req: IncomingMessage & { body?: unknown }, res: ServerResponse) {
  const { toWebRequest, sendResponse } = await import("../src/lib/vercel-http.server");
  const request = toWebRequest(req, "/api/humanize");
  await sendResponse(res, await handleHumanize(request, process.env['GEMINI_API_KEY']));
}