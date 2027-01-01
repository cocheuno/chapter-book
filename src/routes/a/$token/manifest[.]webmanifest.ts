import { createFileRoute } from "@tanstack/react-router";
import { appManifest } from "@/lib/crm/attendee-app-rules";

/** So the home-screen icon opens this attendee's app. It says nothing about whether the link works. */
export const Route = createFileRoute("/a/$token/manifest.webmanifest")({
  server: {
    handlers: {
      GET: ({ params }) =>
        new Response(JSON.stringify(appManifest("Conference", `/a/${encodeURIComponent(params.token)}`)), {
          headers: { "Content-Type": "application/manifest+json; charset=utf-8", "Cache-Control": "no-store" },
        }),
    },
  },
});
