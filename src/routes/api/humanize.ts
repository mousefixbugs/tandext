import { createFileRoute } from "@tanstack/react-router";

export const Route = createFileRoute("/api/humanize")({
  server: { handlers: {
    POST: async ({ request }) => {
      try {
        const { handleHumanize } = await import("@/lib/text-api.server");
        return await handleHumanize(request, process.env['GEMINI_API_KEY']);
      } catch {
        return Response.json({ error: "Humanization couldn't complete. Please try again." }, {
          status: 500, headers: { "Cache-Control": "no-store" },
        });
      }
    },
    GET: () => Response.json({ error: "Use POST for this endpoint." }, { status: 405, headers: { Allow: "POST", "Cache-Control": "no-store" } }),
  } },
});