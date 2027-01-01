import { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/field";
import { DESK_COMMENTS_A_PAGE } from "@/lib/crm/attendee-comment-rules";
import { getDeskPhoto, listDeskComments, removeComment, setAppComments } from "@/lib/crm/attendee-comments";

type Desk = Awaited<ReturnType<typeof listDeskComments>>;

/** Turning comments on and off, and removing them, for one event. */
export function CommentDesk({
  eventId,
  on,
  role,
  onChanged,
}: {
  eventId: string;
  on: boolean;
  role: string;
  onChanged: () => Promise<void>;
}) {
  const canEdit = role !== "viewer";
  const [desk, setDesk] = useState<Desk | null>(null);
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [typed, setTyped] = useState("");
  const [view, setView] = useState({ search: "", limit: DESK_COMMENTS_A_PAGE });
  const [photos, setPhotos] = useState<Record<string, string>>({});

  const load = useCallback(async () => {
    if (!canEdit) return;
    try {
      setDesk(await listDeskComments({ data: { eventId, ...view } }));
      setFailed(false);
    } catch {
      setFailed(true);
    }
  }, [canEdit, eventId, view]);

  useEffect(() => {
    void load();
  }, [load]);

  async function run(work: () => Promise<unknown>, done: string) {
    setBusy(true);
    try {
      await work();
      toast.success(done);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not save");
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="space-y-4">
      <div className="space-y-3 rounded-xl border border-line bg-surface p-4">
        <h2 className="font-display text-xl">{on ? "Comments are on" : "Comments are off"}</h2>
        <p className="text-ink-soft">
          Attendees with their own link can write to everyone or about one session, and add photos. Each comment shows
          the name on the registration.
        </p>
        {role === "admin" ? (
          <Button
            variant={on ? "secondary" : "primary"}
            disabled={busy}
            onClick={() => {
              if (on && !window.confirm("Turn comments off? Attendees stop seeing them. Nothing is deleted.")) return;
              void run(
                async () => {
                  await setAppComments({ data: { eventId, on: !on } });
                  await onChanged();
                },
                on ? "Comments turned off" : "Comments turned on",
              );
            }}
          >
            {on ? "Turn comments off" : "Turn comments on"}
          </Button>
        ) : (
          <p className="text-sm text-muted">An admin turns comments on and off.</p>
        )}
      </div>
      {canEdit ? (
        <div className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <p className="text-sm text-muted">
              {desk
                ? `${desk.total} comments, ${desk.photos} photos. Reported ones come first.`
                : failed
                  ? "Could not load the comments."
                  : "Loading…"}
            </p>
            <Button type="button" variant="secondary" disabled={busy} onClick={() => void load()}>
              Refresh
            </Button>
          </div>
          <form
            className="flex gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              setView({ search: typed.trim(), limit: DESK_COMMENTS_A_PAGE });
            }}
          >
            <Input
              type="search"
              value={typed}
              maxLength={200}
              onChange={(e) => setTyped(e.target.value)}
              placeholder="Search by name or words"
              aria-label="Search comments"
            />
            <Button type="submit" variant="secondary">
              Search
            </Button>
          </form>
          {view.search && desk?.comments.length === 0 ? (
            <p className="text-sm text-muted">No comments match "{view.search}".</p>
          ) : null}
          <ul className="space-y-3">
            {(desk?.comments ?? []).map((comment) => (
              <li key={comment.id} className="space-y-2 break-words rounded-xl border border-line bg-surface p-4">
                {comment.reports > 0 ? (
                  <p className="text-sm font-medium text-danger">
                    Reported by {comment.reports === 1 ? "1 attendee" : `${comment.reports} attendees`}
                  </p>
                ) : null}
                <p className="text-sm text-muted">
                  <span className="font-medium text-ink">{comment.name}</span>
                  {comment.closedTicket ? <span className="text-danger"> (ticket {comment.closedTicket})</span> : null}
                  {" · "}
                  {comment.session ?? "Everyone"}
                  {" · "}
                  {new Date(comment.at).toLocaleString("en-US", {
                    dateStyle: "medium",
                    timeStyle: "short",
                  })}
                </p>
                {comment.body ? <p className="whitespace-pre-wrap">{comment.body}</p> : null}
                {comment.photos.map((id, at) =>
                  photos[id] ? (
                    <img
                      key={id}
                      src={photos[id]}
                      alt={`Photo ${at + 1} from ${comment.name}`}
                      className="max-h-96 rounded-md"
                    />
                  ) : null,
                )}
                <div className="flex flex-wrap gap-2">
                  {comment.photos.some((id) => !photos[id]) ? (
                    <Button
                      type="button"
                      variant="secondary"
                      onClick={() => {
                        for (const id of comment.photos) {
                          void getDeskPhoto({ data: id })
                            .then((photo) => setPhotos((now) => ({ ...now, [id]: photo.src })))
                            .catch((err) =>
                              toast.error(err instanceof Error ? err.message : "Could not load the photo"),
                            );
                        }
                      }}
                    >
                      Show {comment.photos.length === 1 ? "photo" : `${comment.photos.length} photos`}
                    </Button>
                  ) : null}
                  <Button
                    type="button"
                    variant="danger"
                    disabled={busy}
                    onClick={() => {
                      if (!window.confirm(`Remove this comment from ${comment.name}? It cannot be brought back.`))
                        return;
                      void run(async () => {
                        await removeComment({ data: { eventId, commentId: comment.id } });
                        await load();
                      }, "Comment removed");
                    }}
                  >
                    Remove
                  </Button>
                </div>
              </li>
            ))}
          </ul>
          {desk?.more ? (
            <Button
              type="button"
              variant="secondary"
              className="w-full"
              onClick={() => setView((now) => ({ ...now, limit: now.limit + DESK_COMMENTS_A_PAGE }))}
            >
              Show more comments
            </Button>
          ) : null}
        </div>
      ) : null}
    </section>
  );
}
