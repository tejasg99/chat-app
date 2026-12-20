"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { Loader2 } from "lucide-react";
import api from "@/lib/axios";
import { apiErrorMessage } from "@/lib/errors";
import { takeLinkToken } from "@/lib/linkToken";
import { useAuthStore } from "@/stores/authStore";
import { SESSION_HINT_COOKIE } from "@/lib/auth";
import { buttonVariants } from "@/components/ui/button";
import type { ApiResponse, IUser } from "@/types";

type State =
  | { status: "checking" }
  /** signedIn: this browser has a session (maybe another account's: /chats sorts that out) */
  | { status: "verified"; signedIn: boolean }
  | { status: "failed"; message: string };

const INVALID = "This link is invalid or has expired";

// One request per token, even though React runs the effect twice in development
const requests = new Map<string, Promise<IUser>>();
const verify = (token: string): Promise<IUser> => {
  if (!requests.has(token)) {
    requests.set(
      token,
      api
        .post<ApiResponse<{ user: IUser }>>("/auth/verify-email", { token })
        .then(({ data }) => data.data!.user),
    );
  }
  return requests.get(token)!;
};

export function VerifyEmail() {
  const [state, setState] = useState<State>({ status: "checking" });
  const signedIn = state.status === "verified" && state.signedIn;

  useEffect(() => {
    const token = takeLinkToken();
    if (!token) {
      // Reading the address bar can only happen here, after the page has mounted
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setState({ status: "failed", message: INVALID });
      return;
    }
    verify(token)
      .then((user) => {
        // Signed in as this account in this tab: lift the limits straight away
        const me = useAuthStore.getState().user;
        if (me?._id === user._id) useAuthStore.getState().updateUser({ emailVerified: true });
        // This page doesn't restore the session; the readable hint cookie says whether one exists
        const signedIn = document.cookie
          .split("; ")
          .some((c) => c === `${SESSION_HINT_COOKIE}=1`);
        setState({ status: "verified", signedIn });
      })
      .catch((err: unknown) =>
        setState({ status: "failed", message: apiErrorMessage(err, INVALID) }),
      );
  }, []);

  return (
    <div className="w-full max-w-sm" aria-live="polite">
      {state.status === "checking" && (
        <p className="flex items-center gap-2 text-sm text-subtle">
          <Loader2 className="size-4 animate-spin" aria-hidden="true" />
          Checking your link…
        </p>
      )}

      {state.status === "verified" && (
        <>
          <h1 className="font-heading text-2xl font-semibold text-foreground">Email verified</h1>
          <p className="mt-2 text-sm text-subtle">
            {signedIn
              ? "You can now start chats, find people and use random match."
              : "Your account is ready. Sign in with your email and password."}
          </p>
          <Link
            href={signedIn ? "/chats" : "/login"}
            className={buttonVariants({ className: "mt-8 w-full" })}
          >
            {signedIn ? "Go to your chats" : "Sign in"}
          </Link>
        </>
      )}

      {state.status === "failed" && (
        <>
          <h1 className="font-heading text-2xl font-semibold text-foreground">
            We couldn&apos;t verify your email
          </h1>
          <p className="mt-2 text-sm text-subtle">
            {state.message}. Links work once and expire after 24 hours. Sign in and use
            &ldquo;Resend link&rdquo; to get a new one.
          </p>
          <Link
            href="/chats"
            className={buttonVariants({ variant: "secondary", className: "mt-8 w-full" })}
          >
            Sign in
          </Link>
        </>
      )}
    </div>
  );
}
