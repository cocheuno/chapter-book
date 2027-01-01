import { createFileRoute } from "@tanstack/react-router";
import { applyStripePayment } from "@/lib/crm/registration-payment";
import { readStripeEvent, stripeSigned } from "@/lib/payments/stripe-event-rules";

const MAX_BODY = 256 * 1024;

/** The text shows beside the failed delivery in Stripe. */
function answer(status: number, text: string | null = null) {
  return new Response(text, { status, headers: { "Cache-Control": "no-store" } });
}

/** Card payments, reported and signed by Stripe. Any answer but 2xx asks Stripe to send the event again. */
export const Route = createFileRoute("/api/stripe/events")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        if (Number(request.headers.get("content-length") ?? 0) > MAX_BODY) return answer(413);
        const secret = process.env.STRIPE_WEBHOOK_SECRET;
        if (!secret?.trim()) return answer(503, "STRIPE_WEBHOOK_SECRET is not set.");
        const body = await request.text();
        if (!stripeSigned({ header: request.headers.get("stripe-signature"), body, secret, now: new Date() })) {
          return answer(401, "The signature does not match STRIPE_WEBHOOK_SECRET.");
        }
        let payload: unknown;
        try {
          payload = JSON.parse(body);
        } catch {
          return answer(400);
        }
        const reading = readStripeEvent(payload, process.env.VERCEL_ENV === "production");
        if (reading.kind === "wrong_format") return answer(400, "Set this destination's payload to Snapshot.");
        if (reading.kind === "ignored") return answer(204);
        try {
          await applyStripePayment(reading.payment);
          return answer(204);
        } catch (err) {
          console.error("[stripe] event failed:", err instanceof Error ? err.message : String(err));
          return answer(503);
        }
      },
    },
  },
});
