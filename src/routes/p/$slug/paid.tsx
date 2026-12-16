import { createFileRoute } from "@tanstack/react-router";
import { takePayReturn } from "@/lib/payments/pay-return-browser";
import { useEffect } from "react";

export const Route = createFileRoute("/p/$slug/paid")({
  head: () => ({
    meta: [{ title: "Thank you" }, { name: "robots", content: "noindex" }],
  }),
  component: PaidReturn,
});

function PaidReturn() {
  const { slug } = Route.useParams();
  useEffect(() => {
    const token = takePayReturn();
    if (token) window.location.replace(`/r/${token}?paid=1`);
  }, []);
  return (
    <main className="min-h-dvh bg-paper px-4 py-10 text-ink">
      <div className="mx-auto max-w-3xl space-y-6">
        <h1 className="font-display text-4xl">Thank you for your payment.</h1>
        <p>
          Stripe emails you a receipt. The chapter records payments by hand, so your registration page will say Paid once your payment is recorded. You don't need to pay again.
        </p>
        <p>To see your registration, open the link you saved when you registered.</p>
        <a href={`/p/${encodeURIComponent(slug)}`} className="text-bronze underline-offset-2 hover:underline">
          Back to the event page
        </a>
      </div>
    </main>
  );
}
