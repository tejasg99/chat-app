"use client";

import { useState } from "react";
import { toast } from "sonner";
import api from "@/lib/axios";
import { endSession } from "@/lib/auth";
import { keepDeviceChoices } from "@/lib/deviceChoices";
import { apiErrorMessage, hasErrorCode } from "@/lib/errors";
import { ConfirmItsYouDialog } from "./ConfirmItsYouDialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  SettingsSection,
  fieldClass,
  quietButtonClass,
} from "./SettingsSection";

const CONFIRM_WORD = "delete";

export function DeleteAccountSection({
  hasPassword,
}: {
  hasPassword: boolean | undefined;
}) {
  const [open, setOpen] = useState(false);
  const [password, setPassword] = useState("");
  const [typed, setTyped] = useState("");
  const [deleting, setDeleting] = useState(false);
  // Google-only accounts confirm through Google first (S31)
  const [confirmWithGoogle, setConfirmWithGoogle] = useState(false);

  // Password accounts confirm with their password; Google accounts type a word
  const ready = hasPassword
    ? password.length > 0
    : typed.trim().toLowerCase() === CONFIRM_WORD;

  async function remove(e: React.FormEvent) {
    e.preventDefault();
    if (!ready) return;
    setDeleting(true);
    try {
      await keepDeviceChoices(() =>
        api.delete("/users/me", { data: hasPassword ? { password } : {} }),
      );
      endSession();
      window.location.href = "/login";
    } catch (error) {
      if (hasErrorCode(error, "reauth_required")) {
        setOpen(false);
        setConfirmWithGoogle(true);
      } else {
        toast.error(apiErrorMessage(error, "Couldn't delete your account. Try again"));
      }
      setDeleting(false);
    }
  }

  return (
    <SettingsSection
      id="delete"
      title="Delete account"
      tone="danger"
      description="Your profile is removed and you leave every group. Messages you sent stay, shown as from “Deleted account”. This can't be undone."
    >
      <Button
        type="button"
        onClick={() => setOpen(true)}
        className="h-9 rounded-lg px-4 bg-destructive hover:bg-destructive/90 text-white text-sm font-medium"
      >
        Delete my account
      </Button>

      <Dialog
        open={open}
        onOpenChange={(next) => {
          setOpen(next);
          if (!next) {
            setPassword("");
            setTyped("");
          }
        }}
      >
        <DialogContent className="sm:max-w-sm">
          <DialogHeader>
            <DialogTitle>Delete your account?</DialogTitle>
            <DialogDescription>
              You&apos;ll be signed out everywhere. This can&apos;t be undone.
            </DialogDescription>
          </DialogHeader>
          <form method="post" onSubmit={remove} className="space-y-4">
            {hasPassword ? (
              <div className="space-y-1.5">
                <Label htmlFor="delete-password">Your password</Label>
                <Input
                  id="delete-password"
                  type="password"
                  autoComplete="current-password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  className={fieldClass}
                />
              </div>
            ) : (
              <div className="space-y-1.5">
                <Label htmlFor="delete-confirm">
                  Type “{CONFIRM_WORD}” to confirm
                </Label>
                <Input
                  id="delete-confirm"
                  value={typed}
                  onChange={(e) => setTyped(e.target.value)}
                  className={fieldClass}
                />
              </div>
            )}
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setOpen(false)}
                className={quietButtonClass}
              >
                Cancel
              </button>
              <Button
                type="submit"
                disabled={!ready || deleting}
                className="h-9 rounded-lg px-4 bg-destructive hover:bg-destructive/90 text-white text-sm font-medium disabled:opacity-50"
              >
                {deleting ? "Deleting…" : "Delete account"}
              </Button>
            </div>
          </form>
        </DialogContent>
      </Dialog>

      <ConfirmItsYouDialog
        open={confirmWithGoogle}
        onOpenChange={setConfirmWithGoogle}
        hasPassword={false}
        action="delete your account"
        onConfirmed={() => {}}
      />
    </SettingsSection>
  );
}
