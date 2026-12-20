"use client";

import { useState } from "react";
import api from "@/lib/axios";
import { apiErrorMessage } from "@/lib/errors";
import { GOOGLE_AUTH_URL } from "@/lib/config";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { PasswordInput } from "@/components/auth/parts";
import { quietButtonClass } from "./SettingsSection";

/** Where Google sends a Google-only account back to after confirming */
export const GOOGLE_REAUTH_URL = `${GOOGLE_AUTH_URL}?intent=reauth`;

interface ConfirmItsYouDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Accounts without one confirm through Google instead */
  hasPassword: boolean | undefined;
  /** What's being confirmed, e.g. "turn off two-step sign-in" */
  action: string;
  /** The password checked out: the change can go ahead for the next 10 minutes */
  onConfirmed: () => void;
}

/**
 * Asks for the password again (or a trip through Google) before a sensitive
 * change. The server remembers it for this session for 10 minutes.
 */
export function ConfirmItsYouDialog({
  open,
  onOpenChange,
  hasPassword,
  action,
  onConfirmed,
}: ConfirmItsYouDialogProps) {
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function confirm(e: React.FormEvent) {
    e.preventDefault();
    if (!password) return setError("Enter your password");
    setBusy(true);
    setError(null);
    try {
      await api.post("/auth/reauth", { password });
      setPassword("");
      onOpenChange(false);
      onConfirmed();
    } catch (err) {
      setError(apiErrorMessage(err, "Couldn't check your password. Try again"));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        onOpenChange(next);
        if (!next) {
          setPassword("");
          setError(null);
        }
      }}
    >
      <DialogContent className="sm:max-w-sm">
        <DialogHeader>
          <DialogTitle>Confirm it&apos;s you</DialogTitle>
          <DialogDescription>
            {hasPassword
              ? `Enter your password to ${action}.`
              : `Sign in with Google again to ${action}. You'll come back here; then try again.`}
          </DialogDescription>
        </DialogHeader>
        {hasPassword ? (
          <form method="post" onSubmit={confirm} className="space-y-4">
            <div className="space-y-1.5">
              <Label htmlFor="reauth-password">Password</Label>
              <PasswordInput
                id="reauth-password"
                autoComplete="current-password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                aria-invalid={!!error}
                aria-describedby={error ? "reauth-error" : undefined}
                autoFocus
              />
              {error && (
                <p id="reauth-error" role="alert" className="text-xs text-destructive">
                  {error}
                </p>
              )}
            </div>
            <div className="flex justify-end gap-2">
              <button type="button" onClick={() => onOpenChange(false)} className={quietButtonClass}>
                Cancel
              </button>
              <Button type="submit" size="sm" disabled={busy}>
                {busy ? "Checking…" : "Confirm"}
              </Button>
            </div>
          </form>
        ) : (
          <div className="flex justify-end gap-2">
            <button type="button" onClick={() => onOpenChange(false)} className={quietButtonClass}>
              Cancel
            </button>
            <Button
              type="button"
              size="sm"
              onClick={() => {
                // An API route that redirects to Google, not a page: needs a full navigation
                // eslint-disable-next-line @next/next/no-location-assign-relative-destination
                window.location.href = GOOGLE_REAUTH_URL;
              }}
            >
              Continue with Google
            </Button>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
