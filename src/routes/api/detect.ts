import { createFileRoute } from "@tanstack/react-router";

export const Route = createFileRoute("/api/detect")({
  server: { handlers: {
    POST: async ({ request }) => {
      const { handleDetect } = await import("@/lib/text-api.server");
      return handleDetect(request, process.env['HF_TOKEN']);
    },
  } },
});