import { ImagePlus, X } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Field, Select, Textarea } from "@/components/ui/field";
import type { AppGuide, AppMe } from "@/lib/crm/attendee-app";
import { deleteMyComment, listComments, postComment, reportComment } from "@/lib/crm/attendee-comments";
import { COMMENT_MAX, PHOTOS_PER_COMMENT, mergeLatest, type AppComment } from "@/lib/crm/attendee-comment-rules";
import { linkParts } from "@/lib/crm/event-detail-rules";
import { publicErrorText } from "@/lib/crm/public-error";
import { blobToBase64, shrinkPhoto } from "@/lib/shrink-photo";

const REFRESH_MS = 30_000;

/** An unsent comment. The app keeps it while the attendee looks at another tab. */
export type CommentDraft = { body: string; photos: { key: string; blob: Blob; src: string }[] };
export const EMPTY_DRAFT: CommentDraft = { body: "", photos: [] };

const card = "rounded-xl border border-line bg-surface p-4";

function whenText(at: string): string {
  const date = new Date(at);
  const time = date.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" });
  if (date.toDateString() === new Date().toDateString()) return time;
  return `${date.toLocaleDateString("en-US", { month: "short", day: "numeric" })}, ${time}`;
}

export function AttendeeComments({
  guide,
  me,
  token,
  sessionId,
  onSession,
  draft,
  onDraft,
}: {
  guide: AppGuide;
  me: AppMe;
  token: string;
  sessionId: string | null;
  onSession: (id: string | null) => void;
  draft: CommentDraft;
  onDraft: (change: (draft: CommentDraft) => CommentDraft) => void;
}) {
  const allowed = me.access.people;
  return (
    <>
      <h1 className="font-display text-3xl">Comments</h1>
      {allowed ? (
        <>
          <Field label="Comments for">
            <Select value={sessionId ?? ""} onChange={(e) => onSession(e.target.value || null)}>
              <option value="">Everyone</option>
              {guide.days.map((day) => (
                <optgroup key={day.key} label={day.heading || "Sessions"}>
                  {day.sessions
                    .filter((session) => session.canSave)
                    .map((session) => (
                      <option key={session.id} value={session.id}>
                        {session.title}
                      </option>
                    ))}
                </optgroup>
              ))}
            </Select>
          </Field>
          <Feed key={sessionId ?? ""} me={me} token={token} sessionId={sessionId} draft={draft} onDraft={onDraft} />
        </>
      ) : (
        <p className="text-ink-soft">
          {me.access.ticket === "valid"
            ? "Comments are for adult attendees."
            : "Comments open once we receive your payment."}
        </p>
      )}
    </>
  );
}

function Feed({
  me,
  token,
  sessionId,
  draft,
  onDraft,
}: {
  me: AppMe;
  token: string;
  sessionId: string | null;
  draft: CommentDraft;
  onDraft: (change: (draft: CommentDraft) => CommentDraft) => void;
}) {
  const [comments, setComments] = useState<AppComment[] | null>(null);
  const [more, setMore] = useState(false);
  const [failed, setFailed] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const alive = useRef(true);

  const refresh = useCallback(async () => {
    try {
      const latest = await listComments({ data: { token, sessionId, before: null } });
      if (!alive.current) return;
      setComments((shown) => {
        const next = mergeLatest(shown ?? [], latest.comments, latest.more);
        // Older comments already loaded keep their own "Show older".
        if (next.length === latest.comments.length) setMore(latest.more);
        return next;
      });
      setFailed(false);
    } catch {
      if (alive.current) setFailed(true);
    }
  }, [token, sessionId]);

  useEffect(() => {
    alive.current = true;
    void refresh();
    const look = () => {
      if (document.visibilityState === "visible") void refresh();
    };
    const timer = window.setInterval(look, REFRESH_MS);
    document.addEventListener("visibilitychange", look);
    return () => {
      alive.current = false;
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", look);
    };
  }, [refresh]);

  async function older() {
    const last = comments?.[comments.length - 1];
    if (!last) return;
    try {
      const page = await listComments({ data: { token, sessionId, before: { at: last.at, id: last.id } } });
      if (!alive.current) return;
      setComments((shown) => {
        const have = new Set((shown ?? []).map((comment) => comment.id));
        return [...(shown ?? []), ...page.comments.filter((comment) => !have.has(comment.id))];
      });
      setMore(page.more);
    } catch (err) {
      setError(publicErrorText(err, "Could not load older comments. Please try again."));
    }
  }

  async function act(work: () => Promise<unknown>, change: (shown: AppComment[]) => AppComment[], problem: string) {
    setError(null);
    try {
      await work();
      setComments((shown) => (shown ? change(shown) : shown));
    } catch (err) {
      setError(publicErrorText(err, problem));
    }
  }

  return (
    <>
      <Composer me={me} token={token} sessionId={sessionId} draft={draft} onDraft={onDraft} onPosted={refresh} />
      {error ? <p className="text-sm text-danger">{error}</p> : null}
      {failed ? (
        <p role="status" className="text-sm text-danger">
          New comments could not be loaded. The app keeps trying.
        </p>
      ) : null}
      {!comments && !failed ? <p className="text-muted">Loading…</p> : null}
      {comments && comments.length === 0 ? (
        <p className="text-ink-soft">No comments yet. Yours can be the first.</p>
      ) : null}
      <ul className="space-y-3">
        {(comments ?? []).map((comment) => (
          <CommentCard
            key={comment.id}
            comment={comment}
            token={token}
            onDelete={() => {
              if (!window.confirm("Delete your comment?")) return;
              void act(
                () => deleteMyComment({ data: { token, commentId: comment.id } }),
                (shown) => shown.filter((other) => other.id !== comment.id),
                "Could not delete it. Please try again.",
              );
            }}
            onReport={() => {
              if (
                !window.confirm(
                  "Report this comment to the conference staff? They will see the comment, not who reported it.",
                )
              ) {
                return;
              }
              void act(
                () => reportComment({ data: { token, commentId: comment.id } }),
                (shown) => shown.map((other) => (other.id === comment.id ? { ...other, reported: true } : other)),
                "Could not report it. Please try again.",
              );
            }}
          />
        ))}
      </ul>
      {more ? (
        <Button type="button" variant="secondary" className="w-full" onClick={() => void older()}>
          Show older comments
        </Button>
      ) : null}
    </>
  );
}

function CommentCard({
  comment,
  token,
  onDelete,
  onReport,
}: {
  comment: AppComment;
  token: string;
  onDelete: () => void;
  onReport: () => void;
}) {
  const [large, setLarge] = useState<string | null>(null);
  const many = comment.photos.length > 1;
  return (
    <li className={`${card} space-y-2 break-words`}>
      <div className="flex items-baseline justify-between gap-3">
        <p className="min-w-0 font-medium">
          {comment.name}
          {comment.me ? <span className="text-sm font-normal text-muted"> (you)</span> : null}
        </p>
        <time dateTime={comment.at} className="shrink-0 text-sm text-muted">
          {whenText(comment.at)}
        </time>
      </div>
      {comment.body ? (
        <p className="whitespace-pre-wrap">
          {linkParts(comment.body).map((part, at) =>
            part.href ? (
              <a
                key={at}
                href={part.href}
                target="_blank"
                rel="noreferrer nofollow"
                className="break-all text-bronze underline underline-offset-2"
              >
                {part.text}
              </a>
            ) : (
              part.text
            ),
          )}
        </p>
      ) : null}
      {comment.photos.length ? (
        <div className={many ? "grid grid-cols-2 gap-2" : ""}>
          {comment.photos.map((photo, at) => {
            const full = !many || large === photo.id;
            const image = (
              <img
                src={`/a/${encodeURIComponent(token)}/photo/${photo.id}`}
                width={photo.width}
                height={photo.height}
                alt={`Photo ${at + 1} from ${comment.name}`}
                loading="lazy"
                className={`w-full rounded-md bg-paper-2 ${full ? "h-auto" : "aspect-square object-cover"}`}
              />
            );
            return many ? (
              <button
                key={photo.id}
                type="button"
                aria-pressed={full}
                onClick={() => setLarge(full ? null : photo.id)}
                className={full ? "col-span-2" : ""}
              >
                {image}
              </button>
            ) : (
              <div key={photo.id}>{image}</div>
            );
          })}
        </div>
      ) : null}
      <div className="-mb-2 flex justify-end">
        {comment.me ? (
          <button type="button" onClick={onDelete} className="min-h-11 px-2 text-sm text-muted">
            Delete
          </button>
        ) : comment.reported ? (
          <p className="py-3 text-sm text-muted">Reported to staff</p>
        ) : (
          <button type="button" onClick={onReport} className="min-h-11 px-2 text-sm text-muted">
            Report
          </button>
        )}
      </div>
    </li>
  );
}

function Composer({
  me,
  token,
  sessionId,
  draft,
  onDraft,
  onPosted,
}: {
  me: AppMe;
  token: string;
  sessionId: string | null;
  draft: CommentDraft;
  onDraft: (change: (draft: CommentDraft) => CommentDraft) => void;
  onPosted: () => Promise<void>;
}) {
  const [busy, setBusy] = useState<"photo" | "post" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const picker = useRef<HTMLInputElement>(null);
  const room = PHOTOS_PER_COMMENT - draft.photos.length;

  async function add(files: File[]) {
    setBusy("photo");
    setError(files.length > room ? `Add up to ${PHOTOS_PER_COMMENT} photos to one comment.` : null);
    try {
      for (const file of files.slice(0, room)) {
        const blob = await shrinkPhoto(file);
        const photo = {
          key: `${Date.now()}-${Math.random()}`,
          blob,
          src: URL.createObjectURL(blob),
        };
        onDraft((now) => ({ ...now, photos: [...now.photos, photo] }));
      }
    } catch (err) {
      setError(publicErrorText(err, "That photo could not be read. Please choose another."));
    } finally {
      setBusy(null);
    }
  }

  async function post() {
    setBusy("post");
    setError(null);
    try {
      const photos = await Promise.all(draft.photos.map((photo) => blobToBase64(photo.blob)));
      await postComment({ data: { token, sessionId, body: draft.body, photos } });
      for (const photo of draft.photos) URL.revokeObjectURL(photo.src);
      onDraft(() => EMPTY_DRAFT);
      await onPosted();
    } catch (err) {
      setError(publicErrorText(err, "Could not post. Your comment is still here, so please try again."));
    } finally {
      setBusy(null);
    }
  }

  return (
    <form
      className={`${card} space-y-3`}
      onSubmit={(e) => {
        e.preventDefault();
        void post();
      }}
    >
      <Field label={`Posting as ${me.name}`}>
        <Textarea
          value={draft.body}
          maxLength={COMMENT_MAX}
          onChange={(e) => {
            const body = e.target.value;
            onDraft((now) => ({ ...now, body }));
          }}
          placeholder={sessionId ? "A question or thought about this session" : "Say hello, or share something"}
          className="min-h-20"
        />
      </Field>
      {draft.photos.length ? (
        <ul className="grid grid-cols-4 gap-2">
          {draft.photos.map((photo, at) => (
            <li key={photo.key} className="relative">
              <img
                src={photo.src}
                alt={`Photo ${at + 1} to post`}
                className="aspect-square w-full rounded-md object-cover"
              />
              <button
                type="button"
                aria-label={`Take out photo ${at + 1}`}
                disabled={busy !== null}
                onClick={() => {
                  URL.revokeObjectURL(photo.src);
                  onDraft((now) => ({
                    ...now,
                    photos: now.photos.filter((other) => other.key !== photo.key),
                  }));
                }}
                className="absolute right-0 top-0 grid size-9 place-items-center rounded-md bg-ink/70 text-paper"
              >
                <X aria-hidden className="size-4" />
              </button>
            </li>
          ))}
        </ul>
      ) : null}
      <input
        ref={picker}
        type="file"
        accept="image/*"
        multiple
        hidden
        onChange={(e) => {
          const files = [...(e.target.files ?? [])];
          e.target.value = "";
          if (files.length) void add(files);
        }}
      />
      {draft.photos.length ? (
        <p className="text-sm text-ink-soft">Please ask people before you post a photo of them.</p>
      ) : null}
      {error ? <p className="text-sm text-danger">{error}</p> : null}
      <div className="flex justify-between gap-2">
        <Button
          type="button"
          variant="secondary"
          disabled={busy !== null || room <= 0}
          onClick={() => picker.current?.click()}
        >
          <ImagePlus aria-hidden className="size-4 text-bronze" />
          {busy === "photo" ? "Adding…" : "Photo"}
        </Button>
        <Button type="submit" disabled={busy !== null || (!draft.body.trim() && draft.photos.length === 0)}>
          {busy === "post" ? "Posting…" : "Post"}
        </Button>
      </div>
    </form>
  );
}
