import { createFileRoute } from "@tanstack/react-router";
import { applyMailEvent } from "@/lib/mail/outbox";
import { readMailEvent, webhookSigned } from "@/lib/mail/webhook-rules";

const MAX_BODY = 256 * 1024;

function answer(status: number) {
  return new Response(null, { status, headers: { "Cache-Control": "no-store" } });
}

/** Bounces, failures and spam complaints, signed by the mail service. */
export const Route = createFileRoute("/api/mail/events")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        if (Number(request.headers.get("content-length") ?? 0) > MAX_BODY) return answer(413);
        const body = await request.text();
        const signed = webhookSigned({
          id: request.headers.get("svix-id"),
          timestamp: request.headers.get("svix-timestamp"),
          signature: request.headers.get("svix-signature"),
          body,
          secret: process.env.MAIL_WEBHOOK_SECRET,
          now: new Date(),
        });
        if (!signed) return answer(401);
        let payload: unknown;
        try {
          payload = JSON.parse(body);
        } catch {
          return answer(400);
        }
        const event = readMailEvent(payload);
        if (!event) return answer(204);
        try {
          // 503 asks the mail service to send the event again.
          return answer((await applyMailEvent(event)) === "later" ? 503 : 204);
        } catch (err) {
          console.error("[mail] event failed:", err instanceof Error ? err.message : String(err));
          return answer(503);
        }
      },
    },
  },
});
