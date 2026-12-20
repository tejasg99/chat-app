"use client";

import { useState } from "react";
import { Loader2 } from "lucide-react";
import api from "@/lib/axios";
import { apiErrorMessage } from "@/lib/errors";
import { totpCodeSchema } from "@/validations";
import type { ApiResponse, IUser } from "@/types";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

interface TwoStepFormProps {
  /** From the password (or Google) step; good for 5 minutes and 5 tries */
  challengeToken: string;
  onSignedIn: (session: { user: IUser; accessToken: string }) => void;
  /** The challenge ran out: back to the password */
  onRestart: () => void;
}

/** Second step of sign-in when two-step is on: a code from the app, or a recovery code. */
export function TwoStepForm({ challengeToken, onSignedIn, onRestart }: TwoStepFormProps) {
  const [useRecovery, setUseRecovery] = useState(false);
  const [value, setValue] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    let body: Record<string, string>;
    if (useRecovery) {
      if (value.trim().length < 8) return setError("Enter one of your recovery codes");
      body = { challengeToken, recoveryCode: value.trim() };
    } else {
      const parsed = totpCodeSchema.safeParse(value);
      if (!parsed.success) return setError(parsed.error.issues[0].message);
      body = { challengeToken, code: parsed.data };
    }

    setBusy(true);
    setError(null);
    try {
      const { data } = await api.post<ApiResponse<{ user: IUser; accessToken: string }>>(
        "/auth/2fa/verify",
        body,
      );
      onSignedIn(data.data!);
    } catch (err) {
      const status = (err as { response?: { status?: number } })?.response?.status;
      const message = apiErrorMessage(err, "Couldn't check that code. Try again");
      // Spent or expired challenge: the only way on is the password again
      if (status === 429 || /start again/i.test(message)) {
        onRestart();
      }
      setError(message);
      setBusy(false);
    }
  }

  const id = useRecovery ? "recovery-code" : "two-step-code";

  return (
    <div className="w-full max-w-sm">
      <h1 className="font-heading text-2xl font-semibold text-foreground">Two-step sign-in</h1>
      <p className="mt-1 text-sm text-subtle">
        {useRecovery
          ? "Enter one of the recovery codes you saved when you turned two-step on. Each works once."
          : "Enter the 6-digit code from your authenticator app."}
      </p>

      <form method="post" onSubmit={submit} className="mt-8 space-y-4" noValidate>
        <div className="space-y-1.5">
          <Label htmlFor={id}>{useRecovery ? "Recovery code" : "Code"}</Label>
          <Input
            id={id}
            key={id}
            value={value}
            onChange={(e) => setValue(e.target.value)}
            autoComplete="one-time-code"
            inputMode={useRecovery ? "text" : "numeric"}
            autoFocus
            aria-invalid={!!error}
            aria-describedby={error ? `${id}-error` : undefined}
          />
          {error && (
            <p id={`${id}-error`} role="alert" className="text-xs text-destructive">
              {error}
            </p>
          )}
        </div>

        <Button type="submit" disabled={busy} className="mt-2 w-full">
          {busy && <Loader2 className="animate-spin" />}
          {busy ? "Checking…" : "Sign in"}
        </Button>
      </form>

      <div className="mt-6 flex flex-col items-start gap-2 text-sm">
        <button
          type="button"
          className="rounded-sm text-subtle underline-offset-4 hover:text-foreground hover:underline"
          onClick={() => {
            setUseRecovery((v) => !v);
            setValue("");
            setError(null);
          }}
        >
          {useRecovery ? "Use a code from your app instead" : "Lost your phone? Use a recovery code"}
        </button>
        <button
          type="button"
          className="rounded-sm text-subtle underline-offset-4 hover:text-foreground hover:underline"
          onClick={onRestart}
        >
          Start over
        </button>
      </div>
    </div>
  );
}
