import { Navigate, useRouterState } from "@tanstack/react-router";
import { RedirectToSignIn } from "@/lib/auth/gates";
import { signOut } from "@/lib/auth/client";
import { useCurrentUserState } from "@/lib/auth/use-current-user";
import { TWO_FACTOR_REQUIRED_MESSAGE, getSessionContext } from "@/lib/crm/member";
import { Button } from "./ui/button";
import { AppShell } from "./app-shell";
import { useEffect, useState } from "react";

function needsTwoStep(error: unknown): boolean {
  if (typeof error === "string") return error.includes(TWO_FACTOR_REQUIRED_MESSAGE);
  if (!error || typeof error !== "object") return false;
  const row = error as { name?: unknown; message?: unknown };
  if (row.name === "TwoFactorRequiredError") return true;
  return typeof row.message === "string" && row.message.includes(TWO_FACTOR_REQUIRED_MESSAGE);
}

export function Gated({ children }: { children: React.ReactNode }) {
  const { user, isPending } = useCurrentUserState();
  const pathname = useRouterState({ select: (s) => s.location.pathname });
  const [gate, setGate] = useState<"load" | "in" | "out" | "two">("load");
  const [reason, setReason] = useState<string | null>(null);

  useEffect(() => {
    if (isPending) return;
    if (!user) {
      setGate("out");
      return;
    }
    let alive = true;
    getSessionContext()
      .then(() => {
        if (alive) setGate("in");
      })
      .catch((e) => {
        if (!alive) return;
        if (needsTwoStep(e)) {
          if (pathname === "/account/security") {
            setReason(null);
            setGate("in");
            return;
          }
          setGate("two");
          return;
        }
        const msg = e instanceof Error ? e.message : "You are not an operator of this chapter.";
        setReason(msg);
        setGate("out");
      });
    return () => {
      alive = false;
    };
  }, [user, isPending, pathname]);

  if (isPending || (user && gate === "load")) {
    return (
      <div className="flex min-h-dvh items-center justify-center bg-paper text-muted">
        Opening the book…
      </div>
    );
  }
  if (!user) return <RedirectToSignIn />;
  if (gate === "two") return <Navigate to="/account/security" />;
  if (reason) {
    return (
      <main className="grid min-h-dvh place-items-center bg-paper px-6 text-ink">
        <div className="max-w-sm space-y-4">
          <p>{reason}</p>
          <p className="text-sm text-ink-soft">Ask a chapter admin for an invite.</p>
          <Button
            type="button"
            variant="secondary"
            onClick={() => {
              void signOut("/login");
            }}
          >
            Sign out
          </Button>
        </div>
      </main>
    );
  }
  if (gate !== "in") return <RedirectToSignIn />;
  return <AppShell>{children}</AppShell>;
}
