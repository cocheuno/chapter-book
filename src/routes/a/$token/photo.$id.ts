import { createFileRoute } from "@tanstack/react-router";
import { readAppPhoto } from "@/lib/crm/attendee-comments";

/** A comment's photo, under the attendee's own link. Kept on that phone only, never by a shared cache. */
export const Route = createFileRoute("/a/$token/photo/$id")({
  server: {
    handlers: {
      GET: async ({ params }) => {
        const bytes = await readAppPhoto(params.token, params.id).catch(() => null);
        if (!bytes) return new Response(null, { status: 404, headers: { "Cache-Control": "no-store" } });
        return new Response(Buffer.from(bytes), {
          headers: {
            "Content-Type": "image/jpeg",
            "Cache-Control": "private, max-age=3600",
            "X-Content-Type-Options": "nosniff",
          },
        });
      },
    },
  },
});
