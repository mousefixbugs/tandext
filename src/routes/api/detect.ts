import { createFileRoute } from "@tanstack/react-router";

export const Route = createFileRoute("/api/detect")({
  server: { handlers: {
    POST: async ({ request }) => {
      try {
        const { handleDetect } = await import("@/lib/text-api.server");
        return await handleDetect(request, process.env['HF_TOKEN']);
      } catch {
        return Response.json({ error: "Detection couldn't complete. Please try again." }, {
          status: 500, headers: { "Cache-Control": "no-store" },
        });
      }
    },
    GET: () => Response.json({ error: "Use POST for this endpoint." }, { status: 405, headers: { Allow: "POST", "Cache-Control": "no-store" } }),
  } },
});