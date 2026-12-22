import { createFileRoute, Link } from "@tanstack/react-router";
import { ConfirmRemove } from "@/components/confirm-remove";
import { Gated } from "@/components/gate";
import { Button } from "@/components/ui/button";
import { Field, Input } from "@/components/ui/field";
import { addListItem, addSuggestedListItems, deleteListItem, listAllLists, updateChapter } from "@/lib/crm/actions";
import { exportEverything } from "@/lib/crm/export";
import { zipStore } from "@/lib/crm/zip-store";
import { getSessionContext } from "@/lib/crm/member";
import {
  createResetLink,
  inviteOperator,
  listOperators,
  removeUnassignedAccount,
  resetOperatorTwoFactor,
  revokeInvite,
  setOperatorDisabled,
  setOperatorRole,
  signOutEveryone,
} from "@/lib/crm/operators";
import { LIST_KEYS } from "@/lib/crm/lists";
import { useEffect, useState } from "react";
import { toast } from "sonner";

export const Route = createFileRoute("/chapter/")({ component: ChapterPage });

function dataRows(csv: string): number {
  let records = 0;
  let quoted = false;
  for (let i = 0; i < csv.length; i++) {
    const ch = csv[i];
    if (ch === '"') {
      if (quoted && csv[i + 1] === '"') {
        i += 1;
        continue;
      }
      quoted = !quoted;
      continue;
    }
    if (!quoted && ch === "\n") records += 1;
  }
  return Math.max(0, records - 1);
}

function downloadZip(bytes: Uint8Array, filename: string) {
  const copy = new ArrayBuffer(bytes.byteLength);
  new Uint8Array(copy).set(bytes);
  const blob = new Blob([copy], { type: "application/zip" });
  const link = document.createElement("a");
  const href = URL.createObjectURL(blob);
  link.href = href;
  link.download = filename;
  link.click();
  setTimeout(() => URL.revokeObjectURL(href), 1000);
}

function ChapterPage() {
  return (
    <Gated>
      <ChapterInner />
    </Gated>
  );
}

function ChapterInner() {
  const [m, setM] = useState<Awaited<ReturnType<typeof getSessionContext>> | null>(null);
  const [form, setForm] = useState({ name: "", contactLine: "", fromName: "", fromAddress: "", replyTo: "", timezone: "America/Chicago" });
  const [lists, setLists] = useState<Awaited<ReturnType<typeof listAllLists>>>([]);
  const [tab, setTab] = useState<(typeof LIST_KEYS)[number]["key"]>("religious_title");
  const [newValue, setNewValue] = useState("");
  const [ops, setOps] = useState<Awaited<ReturnType<typeof listOperators>> | null>(null);
  const [inviteEmail, setInviteEmail] = useState("");
  const [inviteRole, setInviteRole] = useState<"admin" | "editor" | "viewer">("editor");
  const [inviteLink, setInviteLink] = useState<string | null>(null);
  const [resetLink, setResetLink] = useState<{ email: string | null; url: string } | null>(null);
  const [exporting, setExporting] = useState(false);

  function loadLists() {
    listAllLists().then(setLists);
  }

  useEffect(() => {
    getSessionContext().then((c) => {
      setM(c);
      setForm({
        name: c.chapterName,
        contactLine: c.contactLine ?? "",
        fromName: c.fromName,
        fromAddress: c.fromAddress ?? "",
        replyTo: c.replyTo ?? "",
        timezone: c.timezone,
      });
    });
    loadLists();
    listOperators().then(setOps);
  }, []);
  if (!m) return <p className="text-muted">Loading…</p>;
  const isAdmin = m.role === "admin";
  const current = lists.find((l) => l.key === tab);

  return (
    <div className="mx-auto max-w-2xl space-y-10">
      <div>
        <p className="mb-2 flex flex-wrap gap-4">
          {isAdmin ? (
            <Link to="/chapter/activity" className="text-sm text-bronze hover:underline">
              Activity
            </Link>
          ) : null}
          <Link to="/account/security" className="text-sm text-bronze hover:underline">
            Two-step sign-in
          </Link>
        </p>
        <h1 className="font-display text-3xl">Chapter</h1>
        <p className="text-ink-soft">You are {m.role}. Mailbox, operators, and the lists that fill the dropdowns.</p>
      </div>

      <section className="space-y-4">
        <div>
          <h2 className="font-display text-xl">Operators</h2>
          <p className="text-sm text-ink-soft">
            Invite-only. Copy the link and send it yourself until the chapter mailbox can send mail.
          </p>
        </div>
        <ul className="divide-y divide-line rounded-xl border border-line bg-surface">
          {(ops?.members ?? []).map((row) => (
            <li key={row.user_id} className="flex flex-col gap-2 px-4 py-3 sm:flex-row sm:items-center sm:justify-between">
              <div>
                <p className="font-medium">{row.name || row.email || row.user_id}</p>
                <p className="text-sm text-muted">
                  {[
                    row.email,
                    row.twoFactorEnabled ? "Two-step: on" : "Two-step: off",
                    row.disabled_at ? "disabled" : "",
                    row.user_id === ops?.selfId ? "you" : "",
                    row.reset_created_at ? `reset link ${row.reset_created_at}${row.reset_used_at ? " (used)" : ""}` : "",
                  ]
                    .filter(Boolean)
                    .join(" · ")}
                </p>
              </div>
              {isAdmin ? (
                <div className="flex flex-wrap gap-2">
                  <select
                    className="min-h-11 rounded-lg border border-line bg-paper px-2"
                    value={row.role}
                    disabled={Boolean(row.disabled_at)}
                    onChange={async (e) => {
                      try {
                        await setOperatorRole({
                          data: { userId: row.user_id, role: e.target.value as "admin" | "editor" | "viewer" },
                        });
                        setOps(await listOperators());
                      } catch (err) {
                        toast.error(err instanceof Error ? err.message : "Could not change role");
                        setOps(await listOperators());
                      }
                    }}
                  >
                    <option value="admin">admin</option>
                    <option value="editor">editor</option>
                    <option value="viewer">viewer</option>
                  </select>
                  <Button
                    type="button"
                    variant="secondary"
                    onClick={async () => {
                      try {
                        await setOperatorDisabled({ data: { userId: row.user_id, disabled: !row.disabled_at } });
                        setOps(await listOperators());
                        toast.success(row.disabled_at ? "Restored" : "Disabled");
                      } catch (err) {
                        toast.error(err instanceof Error ? err.message : "Could not update");
                      }
                    }}
                  >
                    {row.disabled_at ? "Restore" : "Disable"}
                  </Button>
                  {row.twoFactorEnabled && row.user_id !== ops?.selfId ? (
                    <Button
                      type="button"
                      variant="secondary"
                      onClick={async () => {
                        if (
                          !window.confirm(
                            "Reset two-step sign-in for this operator? They will be signed out, and the next sign-in needs only the password.",
                          )
                        ) {
                          return;
                        }
                        try {
                          await resetOperatorTwoFactor({ data: { userId: row.user_id } });
                          setOps(await listOperators());
                          toast.success("Two-step sign-in reset");
                        } catch (err) {
                          toast.error(err instanceof Error ? err.message : "Could not reset two-step sign-in");
                        }
                      }}
                    >
                      Reset two-step sign-in
                    </Button>
                  ) : null}
                  <Button
                    type="button"
                    variant="secondary"
                    disabled={Boolean(row.disabled_at)}
                    onClick={async () => {
                      if (
                        !window.confirm(
                          `Create a password reset link for ${row.email}? An earlier reset link for them stops working. When they use it, they are signed out on every device within 5 minutes.`,
                        )
                      ) {
                        return;
                      }
                      try {
                        const r = await createResetLink({ data: { userId: row.user_id } });
                        setResetLink({
                          email: row.email,
                          url: `${window.location.origin}/login?reset=${encodeURIComponent(r.token)}`,
                        });
                        setOps(await listOperators());
                      } catch (err) {
                        toast.error(err instanceof Error ? err.message : "Could not create a reset link");
                      }
                    }}
                  >
                    Reset link
                  </Button>
                </div>
              ) : (
                <p className="text-sm text-muted">{row.role}</p>
              )}
            </li>
          ))}
        </ul>
        {resetLink && (
          <p className="break-all text-sm text-ink-soft">
            Reset link for {resetLink.email}, works once within 60 minutes: {resetLink.url}{" "}
            <button
              type="button"
              className="text-bronze hover:underline"
              onClick={() => {
                void navigator.clipboard.writeText(resetLink.url);
                toast.success("Copied");
              }}
            >
              Copy
            </button>
          </p>
        )}
        {(ops?.invites.length ?? 0) > 0 && (
          <ul className="divide-y divide-line rounded-xl border border-dashed border-line bg-paper-2">
            {ops?.invites.map((inv) => (
              <li key={inv.id} className="flex min-h-11 items-center justify-between gap-3 px-4 py-2">
                <span className="text-sm">
                  {inv.email} · {inv.role} · waiting
                </span>
                {isAdmin && (
                  <button
                    type="button"
                    className="text-sm text-danger hover:underline"
                    onClick={async () => {
                      await revokeInvite({ data: { id: inv.id } });
                      setOps(await listOperators());
                    }}
                  >
                    Revoke
                  </button>
                )}
              </li>
            ))}
          </ul>
        )}
        {isAdmin && (
          <form
            className="space-y-3 rounded-xl border border-line bg-surface p-4"
            onSubmit={async (e) => {
              e.preventDefault();
              try {
                const r = await inviteOperator({ data: { email: inviteEmail, role: inviteRole } });
                const url = `${window.location.origin}/login?invite=${encodeURIComponent(r.token)}`;
                setInviteLink(url);
                setInviteEmail("");
                setOps(await listOperators());
                toast.success("Invite ready — copy the link");
              } catch (err) {
                toast.error(err instanceof Error ? err.message : "Could not invite");
              }
            }}
          >
            <Field label="Invite email">
              <Input
                type="email"
                required
                value={inviteEmail}
                onChange={(e) => setInviteEmail(e.target.value)}
                placeholder="operator@example.com"
              />
            </Field>
            <Field label="Role">
              <select
                className="min-h-11 w-full rounded-lg border border-line bg-paper px-2"
                value={inviteRole}
                onChange={(e) => setInviteRole(e.target.value as "admin" | "editor" | "viewer")}
              >
                <option value="admin">admin</option>
                <option value="editor">editor</option>
                <option value="viewer">viewer</option>
              </select>
            </Field>
            <Button type="submit">Create invite link</Button>
            {inviteLink && (
              <p className="break-all text-sm text-ink-soft">
                {inviteLink}{" "}
                <button
                  type="button"
                  className="text-bronze hover:underline"
                  onClick={() => {
                    void navigator.clipboard.writeText(inviteLink);
                    toast.success("Copied");
                  }}
                >
                  Copy
                </button>
              </p>
            )}
          </form>
        )}
        {isAdmin && (
          <div className="space-y-2">
            <h3 className="font-display text-lg">Accounts without access</h3>
            <p className="text-sm text-ink-soft">
              These sign-ins are not operators. Remove one to free the address.
            </p>
            <ul className="divide-y divide-line rounded-xl border border-line bg-surface">
              {(ops?.unassigned ?? []).map((row) => (
                <li
                  key={row.id}
                  className="flex flex-col gap-2 px-4 py-3 sm:flex-row sm:items-center sm:justify-between"
                >
                  <div>
                    <p className="font-medium">{row.name || row.email}</p>
                    <p className="text-sm text-muted">{row.email}</p>
                  </div>
                  <Button
                    type="button"
                    variant="secondary"
                    onClick={async () => {
                      try {
                        await removeUnassignedAccount({ data: { userId: row.id } });
                        setOps(await listOperators());
                        toast.success("Account removed");
                      } catch (err) {
                        toast.error(err instanceof Error ? err.message : "Could not remove");
                      }
                    }}
                  >
                    Remove
                  </Button>
                </li>
              ))}
              {(ops?.unassigned.length ?? 0) === 0 && (
                <li className="px-4 py-6 text-muted">No accounts are waiting.</li>
              )}
            </ul>
          </div>
        )}
        {isAdmin ? (
          <ConfirmRemove
            title="everyone"
            triggerLabel="Sign out everyone"
            triggerClassName="inline-flex min-h-11 items-center justify-center rounded-md border border-line bg-surface px-4 text-sm font-medium text-ink hover:bg-paper-2"
            heading="Sign out everyone?"
            description="Everyone, including you, will have to sign in again. Signed-in browsers may keep working for up to 5 minutes."
            cancelLabel="Cancel"
            confirmLabel="Sign out everyone"
            onConfirm={async () => {
              try {
                await signOutEveryone({ data: {} });
                window.location.assign("/login");
              } catch (err) {
                toast.error(err instanceof Error ? err.message : "Could not sign everyone out");
              }
            }}
          />
        ) : null}
      </section>

      <form
        className="space-y-3 rounded-xl border border-line bg-surface p-4"
        onSubmit={async (e) => {
          e.preventDefault();
          try {
            await updateChapter({ data: form });
            toast.success("Chapter saved");
          } catch (err) {
            toast.error(err instanceof Error ? err.message : "Only an admin can change this.");
          }
        }}
      >
        <h2 className="font-display text-xl">Mailbox</h2>
        <Field label="Chapter name">
          <Input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} disabled={!isAdmin} />
        </Field>
        <Field label="Contact line">
          <Input value={form.contactLine} onChange={(e) => setForm({ ...form, contactLine: e.target.value })} disabled={!isAdmin} />
        </Field>
        <Field label="From name">
          <Input value={form.fromName} onChange={(e) => setForm({ ...form, fromName: e.target.value })} disabled={!isAdmin} />
        </Field>
        <Field label="From address">
          <Input type="email" value={form.fromAddress} onChange={(e) => setForm({ ...form, fromAddress: e.target.value })} disabled={!isAdmin} />
        </Field>
        <p className="text-sm text-muted">
          The From address must be on the domain set up with the mail service. Replies go to Reply-to, which can be any
          mailbox.
        </p>
        <Field label="Reply-to">
          <Input type="email" value={form.replyTo} onChange={(e) => setForm({ ...form, replyTo: e.target.value })} disabled={!isAdmin} />
        </Field>
        <Field label="Timezone">
          <Input value={form.timezone} onChange={(e) => setForm({ ...form, timezone: e.target.value })} disabled={!isAdmin} />
        </Field>
        {isAdmin && <Button type="submit">Save</Button>}
      </form>

      <section className="space-y-4">
        <div>
          <h2 className="font-display text-xl">Lists</h2>
          <p className="text-sm text-ink-soft">
            Religious titles, academic titles, post-nominals, states, and countries. These fill the dropdowns on people and partners.
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          {LIST_KEYS.map((k) => (
            <button
              key={k.key}
              type="button"
              className={`min-h-11 rounded-full px-3 py-1 text-sm ${tab === k.key ? "bg-ink text-paper" : "bg-paper-2"}`}
              onClick={() => {
                setTab(k.key);
                setNewValue("");
              }}
            >
              {k.label}
            </button>
          ))}
        </div>
        <ul className="divide-y divide-line rounded-xl border border-line bg-surface">
          {(current?.items ?? []).map((item) => (
            <li key={item.id} className="flex min-h-11 items-center justify-between gap-3 px-4 py-2">
              <span>{item.value}</span>
              {isAdmin && (
                <button
                  type="button"
                  className="text-sm text-danger hover:underline"
                  onClick={async () => {
                    await deleteListItem({ data: { id: item.id } });
                    loadLists();
                  }}
                >
                  Remove
                </button>
              )}
            </li>
          ))}
          {(current?.items.length ?? 0) === 0 && (
            <li className="px-4 py-6 text-muted">
              <p>This list is empty.</p>
              {isAdmin && (
                <Button
                  type="button"
                  variant="secondary"
                  className="mt-3"
                  onClick={async () => {
                    try {
                      await addSuggestedListItems({ data: { listKey: tab } });
                      loadLists();
                    } catch (err) {
                      toast.error(err instanceof Error ? err.message : "Could not add the suggested values");
                    }
                  }}
                >
                  Add the suggested values
                </Button>
              )}
            </li>
          )}
        </ul>
        {isAdmin ? (
          <form
            className="flex flex-col gap-2 sm:flex-row"
            onSubmit={async (e) => {
              e.preventDefault();
              if (!newValue.trim()) return;
              try {
                await addListItem({ data: { listKey: tab, value: newValue } });
                setNewValue("");
                loadLists();
                toast.success("Added");
              } catch (err) {
                toast.error(err instanceof Error ? err.message : "Could not add");
              }
            }}
          >
            <Input value={newValue} onChange={(e) => setNewValue(e.target.value)} placeholder="Add a value" required />
            <Button type="submit">Add</Button>
          </form>
        ) : (
          <p className="text-sm text-muted">Only an admin can add or remove list values.</p>
        )}
      </section>

      {isAdmin && (
        <section className="space-y-3 rounded-xl border border-line bg-surface p-4">
          <h2 className="font-display text-xl">Export spreadsheets</h2>
          <p className="text-sm text-ink-soft">
            A copy of your records as spreadsheets. It does not include pictures, guardian consents, sign-in accounts
            or held mail, and it cannot be loaded back automatically. For a full restore point, see docs/HOSTING.md,
            Backups. It includes safe-environment dates, notes and the activity log. It contains personal
            information: keep it in the chapter's private storage and do not email it.
          </p>
          <Button
            type="button"
            disabled={exporting}
            onClick={async () => {
              setExporting(true);
              try {
                const result = await exportEverything();
                const encoder = new TextEncoder();
                const packed = [
                  ...result.files.map((file) => ({ name: file.file, data: encoder.encode(file.csv) })),
                  { name: "README.txt", data: encoder.encode(result.readme) },
                ];
                downloadZip(zipStore(packed, new Date()), `chapter-book-export-${result.exportedOn}.zip`);
                const rows = result.files.reduce((sum, file) => sum + dataRows(file.csv), 0);
                toast.success(`Downloaded: ${result.files.length} files, ${rows} rows`);
              } catch (err) {
                toast.error(err instanceof Error ? err.message : "Could not export");
              } finally {
                setExporting(false);
              }
            }}
          >
            {exporting ? "Preparing…" : "Download full export"}
          </Button>
        </section>
      )}

      <p className="text-sm text-muted">
        Letters are recorded in the chapter mailroom. Connect your real sending domain on the from-address when you
        publish; the confirm-count step still applies.
      </p>
    </div>
  );
}
