import { createFileRoute } from "@tanstack/react-router";
import { AttendeeApp } from "@/components/attendee-app";
import { getAttendeeApp } from "@/lib/crm/attendee-app";

export const Route = createFileRoute("/a/$token/")({
  loader: async ({ params }) => ({ app: await getAttendeeApp({ data: params.token }) }),
  head: ({ loaderData, params }) => ({
    meta: [
      { title: loaderData?.app?.guide.title ?? "Conference app" },
      { name: "robots", content: "noindex" },
      { name: "apple-mobile-web-app-title", content: "Conference" },
    ],
    links: [
      { rel: "manifest", href: `/a/${encodeURIComponent(params.token)}/manifest.webmanifest` },
      { rel: "apple-touch-icon", href: "/app/icon-180.png" },
    ],
  }),
  errorComponent: AppUnavailable,
  component: PrivateApp,
});

function AppUnavailable() {
  return (
    <main className="grid min-h-dvh place-items-center bg-paper px-6 text-ink">
      <p>The app is not available right now. Please try again in a few minutes.</p>
    </main>
  );
}

function PrivateApp() {
  const { app } = Route.useLoaderData();
  const { token } = Route.useParams();
  if (!app) {
    return (
      <main className="grid min-h-dvh place-items-center bg-paper px-6 text-center text-ink">
        <p className="max-w-sm">
          This link does not open an app. It may have been replaced by a newer one. Open your registration page to get a
          new link, or contact the chapter.
        </p>
      </main>
    );
  }
  return <AttendeeApp guide={app.guide} me={app.me} token={token} />;
}
