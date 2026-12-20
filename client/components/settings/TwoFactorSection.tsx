"use client";

import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import api from "@/lib/axios";
import { apiErrorMessage, hasErrorCode } from "@/lib/errors";
import { useAuthStore } from "@/stores/authStore";
import { totpCodeSchema } from "@/validations";
import type { ApiResponse, IUser } from "@/types";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { ConfirmItsYouDialog } from "./ConfirmItsYouDialog";
import { SettingsSection, primaryButtonClass, quietButtonClass } from "./SettingsSection";

const statusKey = ["auth", "2fa"] as const;

interface Setup {
  secret: string;
  otpauthUri: string;
  qrCode: string;
}

/** Recovery codes, shown once, with a way to copy them all */
function RecoveryCodes({ codes, onDone }: { codes: string[]; onDone: () => void }) {
  return (
    <div className="space-y-3">
      <p className="text-sm text-foreground">
        Save these recovery codes somewhere safe, like a password manager. Each one signs you in once
        if you lose your phone. You won&apos;t see them again.
      </p>
      <ul
        aria-label="Recovery codes"
        className="grid grid-cols-2 gap-x-6 gap-y-1 rounded-lg bg-raised p-4 font-mono text-sm text-foreground"
      >
        {codes.map((c) => (
          <li key={c}>{c}</li>
        ))}
      </ul>
      <div className="flex gap-2">
        <button
          type="button"
          className={quietButtonClass}
          onClick={() =>
            void navigator.clipboard
              ?.writeText(codes.join("\n"))
              .then(() => toast.success("Recovery codes copied"))
              .catch(() => toast.error("Couldn't copy. Select and copy them instead"))
          }
        >
          Copy codes
        </button>
        <Button type="button" size="sm" onClick={onDone}>
          I&apos;ve saved them
        </Button>
      </div>
    </div>
  );
}

export function TwoFactorSection({ me }: { me: IUser | undefined }) {
  const queryClient = useQueryClient();
  const [setup, setSetup] = useState<Setup | null>(null);
  const [code, setCode] = useState("");
  const [codeError, setCodeError] = useState<string | null>(null);
  const [codes, setCodes] = useState<string[] | null>(null);
  const [busy, setBusy] = useState(false);
  /** A change waiting for "confirm it's you" */
  const [pending, setPending] = useState<{ action: string; run: () => Promise<void> } | null>(
    null,
  );

  const enabled = !!me?.twoFactorEnabled;
  const { data: status } = useQuery({
    queryKey: statusKey,
    enabled,
    queryFn: async () => {
      const { data } = await api.get<ApiResponse<{ enabled: boolean; recoveryCodesLeft: number }>>(
        "/auth/2fa",
      );
      return data.data!;
    },
  });

  const refresh = (twoFactorEnabled: boolean) => {
    useAuthStore.getState().updateUser({ twoFactorEnabled });
    void queryClient.invalidateQueries({ queryKey: ["users", "me"] });
    void queryClient.invalidateQueries({ queryKey: statusKey });
  };

  /** Runs a change that needs a fresh sign-in, asking for one first if the server wants it */
  async function sensitive(action: string, run: () => Promise<void>) {
    setBusy(true);
    try {
      await run();
    } catch (error) {
      if (hasErrorCode(error, "reauth_required")) setPending({ action, run });
      else toast.error(apiErrorMessage(error, "That didn't work. Try again"));
    } finally {
      setBusy(false);
    }
  }

  async function begin() {
    setBusy(true);
    try {
      const { data } = await api.post<ApiResponse<Setup>>("/auth/2fa/setup");
      setSetup(data.data!);
      setCode("");
      setCodeError(null);
    } catch (error) {
      toast.error(apiErrorMessage(error, "Couldn't start setup. Try again"));
    } finally {
      setBusy(false);
    }
  }

  async function confirmSetup(e: React.FormEvent) {
    e.preventDefault();
    const parsed = totpCodeSchema.safeParse(code);
    if (!parsed.success) return setCodeError(parsed.error.issues[0].message);
    setBusy(true);
    setCodeError(null);
    try {
      const { data } = await api.post<ApiResponse<{ recoveryCodes: string[] }>>(
        "/auth/2fa/enable",
        { code: parsed.data },
      );
      setSetup(null);
      setCodes(data.data!.recoveryCodes);
      refresh(true);
    } catch (error) {
      setCodeError(apiErrorMessage(error, "Couldn't check that code. Try again"));
    } finally {
      setBusy(false);
    }
  }

  const turnOff = () =>
    sensitive("turn off two-step sign-in", async () => {
      await api.post("/auth/2fa/disable");
      refresh(false);
      toast.success("Two-step sign-in is off");
    });

  const newCodes = () =>
    sensitive("make new recovery codes", async () => {
      const { data } = await api.post<ApiResponse<{ recoveryCodes: string[] }>>(
        "/auth/2fa/recovery-codes",
      );
      setCodes(data.data!.recoveryCodes);
      void queryClient.invalidateQueries({ queryKey: statusKey });
    });

  return (
    <SettingsSection
      id="two-step"
      title="Two-step sign-in"
      description="After your password (or Google), signing in also asks for a code from an authenticator app on your phone."
    >
      {codes ? (
        <RecoveryCodes codes={codes} onDone={() => setCodes(null)} />
      ) : setup ? (
        <form method="post" onSubmit={confirmSetup} className="space-y-4">
          <p className="text-sm text-foreground">
            Scan this with an authenticator app (Google Authenticator, 1Password, Authy and others),
            then enter the code it shows.
          </p>
          {/* A data URL made by our own API, so next/image adds nothing */}
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src={setup.qrCode}
            alt="QR code for your authenticator app"
            width={176}
            height={176}
            className="rounded-lg bg-white p-2"
          />
          <p className="text-sm text-muted-foreground">
            Can&apos;t scan it? Enter this key instead:{" "}
            <code className="break-all font-mono text-foreground" aria-label="Setup key">
              {setup.secret}
            </code>
          </p>
          <div className="max-w-48 space-y-1.5">
            <Label htmlFor="setup-code">Code from the app</Label>
            <Input
              id="setup-code"
              value={code}
              onChange={(e) => setCode(e.target.value)}
              inputMode="numeric"
              autoComplete="one-time-code"
              aria-invalid={!!codeError}
              aria-describedby={codeError ? "setup-code-error" : undefined}
            />
            {codeError && (
              <p id="setup-code-error" role="alert" className="text-xs text-destructive">
                {codeError}
              </p>
            )}
          </div>
          <div className="flex gap-2">
            <button type="submit" className={primaryButtonClass} disabled={busy}>
              {busy ? "Checking…" : "Turn on"}
            </button>
            <button type="button" className={quietButtonClass} onClick={() => setSetup(null)}>
              Cancel
            </button>
          </div>
        </form>
      ) : enabled ? (
        <div className="space-y-3">
          <p className="text-sm text-foreground">
            On.{" "}
            {status && (
              <span className="text-muted-foreground">
                {status.recoveryCodesLeft} recovery{" "}
                {status.recoveryCodesLeft === 1 ? "code" : "codes"} left.
              </span>
            )}
          </p>
          <div className="flex flex-wrap gap-2">
            <button type="button" className={quietButtonClass} disabled={busy} onClick={() => void newCodes()}>
              New recovery codes
            </button>
            {me?.role === "admin" ? (
              <p className="self-center text-xs text-muted-foreground">
                Admins keep two-step on: moderation tools need it.
              </p>
            ) : (
              <button type="button" className={quietButtonClass} disabled={busy} onClick={() => void turnOff()}>
                Turn off
              </button>
            )}
          </div>
        </div>
      ) : (
        <div className="space-y-3">
          {me?.role === "admin" && (
            <p className="text-sm text-foreground">Moderation tools need two-step sign-in on.</p>
          )}
          <button type="button" className={primaryButtonClass} disabled={busy} onClick={() => void begin()}>
            Set up two-step sign-in
          </button>
        </div>
      )}

      <ConfirmItsYouDialog
        open={!!pending}
        onOpenChange={(open) => !open && setPending(null)}
        hasPassword={me?.hasPassword}
        action={pending?.action ?? ""}
        onConfirmed={() => {
          const next = pending;
          setPending(null);
          if (next) void sensitive(next.action, next.run);
        }}
      />
    </SettingsSection>
  );
}
