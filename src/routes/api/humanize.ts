import { createFileRoute } from "@tanstack/react-router";

export const Route = createFileRoute("/api/humanize")({
  server: { handlers: {
    POST: async ({ request }) => {
      const { handleHumanize } = await import("@/lib/text-api.server");
      return handleHumanize(request, process.env['GEMINI_API_KEY']);
    },
  } },
});