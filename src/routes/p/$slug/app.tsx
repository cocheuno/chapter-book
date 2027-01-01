import { createFileRoute, notFound } from "@tanstack/react-router";
import { AttendeeApp } from "@/components/attendee-app";
import { getPublicApp } from "@/lib/crm/attendee-app";

export const Route = createFileRoute("/p/$slug/app")({
  loader: async ({ params }) => {
    const guide = await getPublicApp({ data: params.slug });
    if (!guide) throw notFound();
    return { guide };
  },
  head: ({ loaderData }) => ({
    meta: [
      { title: loaderData?.guide.title ?? "Conference app" },
      { name: "robots", content: "noindex" },
      { name: "apple-mobile-web-app-title", content: "Conference" },
    ],
    links: [{ rel: "apple-touch-icon", href: "/app/icon-180.png" }],
  }),
  notFoundComponent: () => (
    <main className="grid min-h-dvh place-items-center bg-paper px-6 text-ink">
      <p>That page is not published.</p>
    </main>
  ),
  errorComponent: () => (
    <main className="grid min-h-dvh place-items-center bg-paper px-6 text-ink">
      <p>The app is not available right now. Please try again in a few minutes.</p>
    </main>
  ),
  component: PublicApp,
});

function PublicApp() {
  const { guide } = Route.useLoaderData();
  return <AttendeeApp guide={guide} me={null} token={null} />;
}
