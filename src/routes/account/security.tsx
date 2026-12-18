import { createFileRoute } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { Gated } from "@/components/gate";
import { Button } from "@/components/ui/button";
import { Field, Input } from "@/components/ui/field";
import { authClient } from "@/lib/auth/client";
import { twoStepCodeMessage } from "@/lib/auth/two-step-messages";
import { getSecurityStatus } from "@/lib/crm/member";

export const Route = createFileRoute("/account/security")({ component: SecurityPage });

const SAVED_CODES = "Each code works once. Keep them somewhere safe. You will not see them again.";

type Status = { enabled: boolean; required: boolean; role: string };

function readSetup(totpURI: string): { secret: string; account: string } {
  let secret = "";
  let account = "";
  try {
    const url = new URL(totpURI);
    secret = url.searchParams.get("secret") ?? "";
    const label = decodeURIComponent(url.pathname.replace(/^\//, ""));
    const colon = label.indexOf(":");
    account = colon >= 0 ? label.slice(colon + 1) : label;
  } catch {
    const match = /[?&]secret=([^&]+)/.exec(totpURI);
    secret = match?.[1] ? decodeURIComponent(match[1]) : "";
  }
  return { secret, account };
}

function passwordMessage(error: { code?: string; message?: string } | null | undefined): string {
  if (error?.code === "INVALID_PASSWORD" || /password/i.test(error?.message ?? "")) {
    return "That password is not right.";
  }
  return "Could not continue. Try again.";
}

async function copyText(value: string) {
  try {
    await navigator.clipboard.writeText(value);
    toast.success("Copied");
  } catch {
    toast.error("Could not copy");
  }
}

function SecurityPage() {
  return (
    <Gated>
      <SecurityInner />
    </Gated>
  );
}

function SecurityInner() {
  const [status, setStatus] = useState<Status | null>(null);
  const [password, setPassword] = useState("");
  const [code, setCode] = useState("");
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [setup, setSetup] = useState<{ secret: string; account: string; totpURI: string } | null>(null);
  const [pendingCodes, setPendingCodes] = useState<string[] | null>(null);
  const [shownCodes, setShownCodes] = useState<string[] | null>(null);
  const [saved, setSaved] = useState(false);
  const [freshCodes, setFreshCodes] = useState(false);

  function load() {
    getSecurityStatus()
      .then((next) => {
        setStatus(next);
        if (next.enabled) {
          setSetup(null);
          setPendingCodes(null);
        }
      })
      .catch((error) => {
        setErr(error instanceof Error ? error.message : "Could not load");
      });
  }

  useEffect(() => {
    load();
  }, []);

  async function onEnable(e: React.FormEvent) {
    e.preventDefault();
    setErr(null);
    setBusy(true);
    try {
      const r = await authClient.twoFactor.enable({ password });
      if (r.error || !r.data || r.data.method !== "totp" || !r.data.totpURI) {
        setErr(passwordMessage(r.error));
        return;
      }
      const parts = readSetup(r.data.totpURI);
      if (!parts.secret) {
        setErr("Could not continue. Try again.");
        return;
      }
      setSetup({ ...parts, totpURI: r.data.totpURI });
      setPendingCodes(r.data.backupCodes);
      setPassword("");
      setCode("");
    } finally {
      setBusy(false);
    }
  }

  async function onConfirm(e: React.FormEvent) {
    e.preventDefault();
    setErr(null);
    setBusy(true);
    try {
      const r = await authClient.twoFactor.verifyTotp({ code: code.trim() });
      if (r.error) {
        setErr(twoStepCodeMessage(r.error));
        return;
      }
      setShownCodes(pendingCodes ?? []);
      setPendingCodes(null);
      setSetup(null);
      setCode("");
      setSaved(false);
      setFreshCodes(false);
      setStatus((current) => (current ? { ...current, enabled: true } : current));
    } finally {
      setBusy(false);
    }
  }

  async function onNewCodes(e: React.FormEvent) {
    e.preventDefault();
    setErr(null);
    setBusy(true);
    try {
      const r = await authClient.twoFactor.generateBackupCodes({ password });
      if (r.error || !r.data?.backupCodes) {
        setErr(passwordMessage(r.error));
        return;
      }
      setShownCodes(r.data.backupCodes);
      setPassword("");
      setSaved(false);
      setFreshCodes(true);
    } finally {
      setBusy(false);
    }
  }

  async function onDisable(e: React.FormEvent) {
    e.preventDefault();
    setErr(null);
    setBusy(true);
    try {
      const r = await authClient.twoFactor.disable({ password });
      if (r.error) {
        setErr(passwordMessage(r.error));
        return;
      }
      setPassword("");
      setShownCodes(null);
      setSetup(null);
      load();
    } finally {
      setBusy(false);
    }
  }

  if (!status && !err) return <p className="text-muted">Loading…</p>;

  return (
    <div className="mx-auto max-w-lg space-y-6">
      <div>
        <h1 className="font-display text-3xl">Two-step sign-in</h1>
      </div>
      {err && <p className="text-sm text-danger">{err}</p>}
      {shownCodes ? (
        <section className="space-y-4">
          <p className="font-mono text-sm break-all whitespace-pre-wrap rounded-lg border border-line bg-surface p-4">
            {shownCodes.join("\n")}
          </p>
          <Button type="button" variant="secondary" onClick={() => void copyText(shownCodes.join("\n"))}>
            Copy
          </Button>
          <p>{SAVED_CODES}</p>
          {freshCodes ? (
            <Button
              type="button"
              onClick={() => {
                setShownCodes(null);
                setFreshCodes(false);
              }}
            >
              Done
            </Button>
          ) : (
            <form
              className="space-y-3"
              onSubmit={(e) => {
                e.preventDefault();
                if (!saved) return;
                setShownCodes(null);
                window.location.href = "/";
              }}
            >
              <label className="flex min-h-11 items-center gap-2 text-sm">
                <input type="checkbox" checked={saved} onChange={(e) => setSaved(e.target.checked)} />
                I saved these codes
              </label>
              <Button type="submit" disabled={!saved}>
                Done
              </Button>
            </form>
          )}
        </section>
      ) : setup ? (
        <section className="space-y-4">
          <p className="font-mono text-sm break-all rounded-lg border border-line bg-surface p-4">{setup.secret}</p>
          <Button type="button" variant="secondary" onClick={() => void copyText(setup.secret)}>
            Copy
          </Button>
          <p>Account name: {setup.account}</p>
          {setup.totpURI.startsWith("otpauth:") ? (
            <p>
              <a href={setup.totpURI} className="text-bronze hover:underline">
                Open in an authenticator app on this device
              </a>
            </p>
          ) : null}
          <form onSubmit={onConfirm} className="space-y-3">
            <Field label="Code from your authenticator app">
              <Input
                value={code}
                onChange={(e) => setCode(e.target.value)}
                inputMode="numeric"
                autoComplete="one-time-code"
                maxLength={6}
                required
              />
            </Field>
            <Button type="submit" disabled={busy}>
              Confirm
            </Button>
          </form>
        </section>
      ) : status?.enabled ? (
        <section className="space-y-6">
          <p>Two-step sign-in is on.</p>
          <form onSubmit={onNewCodes} className="space-y-3">
            <h2 className="font-display text-xl">New backup codes</h2>
            <Field label="Current password">
              <Input
                type="password"
                autoComplete="current-password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                required
              />
            </Field>
            <Button type="submit" variant="secondary" disabled={busy}>
              New backup codes
            </Button>
          </form>
          {status.required ? (
            <p>Admins must keep two-step sign-in on.</p>
          ) : (
            <form onSubmit={onDisable} className="space-y-3">
              <h2 className="font-display text-xl">Turn off</h2>
              <Field label="Current password">
                <Input
                  type="password"
                  autoComplete="current-password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  required
                />
              </Field>
              <Button type="submit" variant="secondary" disabled={busy}>
                Turn off
              </Button>
            </form>
          )}
        </section>
      ) : (
        <form onSubmit={onEnable} className="space-y-3">
          <p>Two-step sign-in asks for a code from an authenticator app after your password.</p>
          <p>Enter your current password, add the setup key to the app, and confirm with a code.</p>
          <Field label="Current password">
            <Input
              type="password"
              autoComplete="current-password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              required
            />
          </Field>
          <Button type="submit" disabled={busy}>
            Continue
          </Button>
        </form>
      )}
    </div>
  );
}
