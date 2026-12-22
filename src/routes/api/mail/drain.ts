import { createFileRoute } from "@tanstack/react-router";
import { drainOutbox } from "@/lib/mail/outbox";
import { cronAllowed } from "@/lib/mail/webhook-rules";

function json(data: unknown, status = 200) {
  return Response.json(data, { status, headers: { "Cache-Control": "no-store" } });
}

/** Called once a day by the host's schedule. Sends mail that is waiting. Never touches held mail. */
export const Route = createFileRoute("/api/mail/drain")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        if (!cronAllowed(request.headers.get("authorization"), process.env.CRON_SECRET)) {
          return json({ error: "unauthorized" }, 401);
        }
        try {
          const result = await drainOutbox({ limit: 100, budgetMs: 45_000 });
          return json({ sent: result.sent, failed: result.failed, stopped: result.stopped !== null });
        } catch (err) {
          console.error("[mail] drain failed:", err instanceof Error ? err.message : String(err));
          return json({ error: "unavailable" }, 503);
        }
      },
    },
  },
});
