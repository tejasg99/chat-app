"use client";

import { useEffect, useState } from "react";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { toast } from "sonner";
import { apiErrorMessage } from "@/lib/errors";
import { Loader2 } from "lucide-react";

import { loginSchema, LoginFormData } from "@/validations";
import api from "@/lib/axios";
import { startSession } from "@/lib/auth";
import { ApiResponse, IUser, TwoFactorChallenge } from "@/types";
import { TwoStepForm } from "./TwoStepForm";

import { Button } from "@/components/ui/button";
import { GoogleButton, OrDivider, PasswordInput } from "./parts";
import { Input } from "@/components/ui/input";
import {
  Form,
  FormControl,
  FormField,
  FormItem,
  FormLabel,
  FormMessage,
} from "@/components/ui/form";

type LoginResult = { user: IUser; accessToken: string } | TwoFactorChallenge;

export function LoginForm() {
  const router = useRouter();
  // Set when the password (or Google) checked out and two-step is on
  const [challenge, setChallenge] = useState<string | null>(null);

  const form = useForm<LoginFormData>({
    resolver: zodResolver(loginSchema),
    defaultValues: { email: "", password: "" },
  });

  const { isSubmitting } = form.formState;

  // Google sign-in with two-step on comes back as /login#twoStep=<token>
  useEffect(() => {
    const match = window.location.hash.match(/^#twoStep=([\w-]+)$/);
    if (!match) return;
    // Keep the token out of history and bookmarks
    window.history.replaceState(null, "", window.location.pathname + window.location.search);
    // eslint-disable-next-line react-hooks/set-state-in-effect -- the fragment is only readable after mount
    setChallenge(match[1]);
  }, []);

  function signedIn(session: { user: IUser; accessToken: string }) {
    startSession(session.accessToken, session.user);
    router.push("/chats");
  }

  // Google sign-in failures come back as /login?error=...
  useEffect(() => {
    const error = new URLSearchParams(window.location.search).get("error");
    if (!error) return;
    toast.error(
      error === "google_unverified"
        ? "Your Google email isn't verified, so it can't be used to sign in"
        : "Google sign-in didn't finish. Try again",
    );
  }, []);

  async function onSubmit(values: LoginFormData) {
    try {
      const { data } = await api.post<ApiResponse<LoginResult>>("/auth/login", values);

      if (!data.data) throw new Error(data.message);
      if ("twoFactorRequired" in data.data) {
        setChallenge(data.data.challengeToken);
        return;
      }
      signedIn(data.data);
    } catch (err: unknown) {
      toast.error(apiErrorMessage(err, "Couldn't sign in. Try again"));
    }
  }

  if (challenge) {
    return (
      <TwoStepForm
        challengeToken={challenge}
        onSignedIn={signedIn}
        onRestart={() => {
          setChallenge(null);
          form.resetField("password");
        }}
      />
    );
  }

  return (
    <div className="w-full max-w-sm">
      <h1 className="font-heading text-2xl font-semibold text-foreground">Sign in</h1>
      <p className="mt-1 text-sm text-subtle">
        New here?{" "}
        <Link
          href="/signup"
          className="rounded-sm font-medium text-foreground underline underline-offset-4 decoration-input hover:decoration-foreground"
        >
          Create an account
        </Link>
      </p>

      <Form {...form}>
        <form method="post" onSubmit={form.handleSubmit(onSubmit)} className="mt-8 space-y-4" noValidate>
          <FormField
            control={form.control}
            name="email"
            render={({ field }) => (
              <FormItem className="space-y-1.5">
                <FormLabel>Email</FormLabel>
                <FormControl>
                  <Input type="email" autoComplete="email" {...field} />
                </FormControl>
                <FormMessage className="text-xs text-destructive" />
              </FormItem>
            )}
          />

          <FormField
            control={form.control}
            name="password"
            render={({ field }) => (
              <FormItem className="space-y-1.5">
                <div className="flex items-baseline justify-between">
                  <FormLabel>Password</FormLabel>
                  <Link
                    href="/forgot-password"
                    className="rounded-sm text-xs text-subtle underline-offset-4 hover:text-foreground hover:underline"
                  >
                    Forgot password?
                  </Link>
                </div>
                <FormControl>
                  <PasswordInput autoComplete="current-password" {...field} />
                </FormControl>
                <FormMessage className="text-xs text-destructive" />
              </FormItem>
            )}
          />

          <Button type="submit" disabled={isSubmitting} className="mt-2 w-full">
            {isSubmitting && <Loader2 className="animate-spin" />}
            {isSubmitting ? "Signing in…" : "Sign in"}
          </Button>
        </form>
      </Form>

      <OrDivider />
      <GoogleButton />
    </div>
  );
}
