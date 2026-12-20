"use client";

import { useState } from "react";
import { toast } from "sonner";
import api from "@/lib/axios";
import { apiErrorMessage } from "@/lib/errors";
import type { ApiResponse } from "@/types";
import { newPasswordProblem } from "@/validations";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Button } from "@/components/ui/button";
import { fieldClass, primaryButtonClass } from "./SettingsSection";

/** Checks the form before it's sent; returns an error per field. */
export function validatePasswordChange(values: {
  current: string;
  next: string;
  confirm: string;
}): Partial<Record<"current" | "next" | "confirm", string>> {
  const errors: Partial<Record<"current" | "next" | "confirm", string>> = {};
  if (!values.current) errors.current = "Enter your current password";
  const problem = newPasswordProblem(values.next);
  if (problem) errors.next = problem;
  else if (values.next === values.current)
    errors.next = "Choose a different password";
  if (values.confirm !== values.next) errors.confirm = "Passwords don't match";
  return errors;
}

export function ChangePasswordForm({ onChanged }: { onChanged?: () => void }) {
  const [values, setValues] = useState({ current: "", next: "", confirm: "" });
  const [submitted, setSubmitted] = useState(false);
  const [saving, setSaving] = useState(false);
  const errors = submitted ? validatePasswordChange(values) : {};

  const field = (key: keyof typeof values) => ({
    value: values[key],
    onChange: (e: React.ChangeEvent<HTMLInputElement>) =>
      setValues((v) => ({ ...v, [key]: e.target.value })),
    "aria-invalid": !!errors[key],
    "aria-describedby": errors[key] ? `pw-${key}-error` : undefined,
  });

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setSubmitted(true);
    if (Object.keys(validatePasswordChange(values)).length > 0) return;
    setSaving(true);
    try {
      const { data } = await api.post<
        ApiResponse<{ otherSessionsEnded: number }>
      >("/auth/change-password", {
        currentPassword: values.current,
        newPassword: values.next,
      });
      const ended = data.data?.otherSessionsEnded ?? 0;
      toast.success(
        ended > 0
          ? `Password changed. Signed out of ${ended} other ${ended === 1 ? "device" : "devices"}`
          : "Password changed",
      );
      setValues({ current: "", next: "", confirm: "" });
      setSubmitted(false);
      onChanged?.();
    } catch (error) {
      toast.error(apiErrorMessage(error, "Couldn't change your password. Try again"));
    } finally {
      setSaving(false);
    }
  }

  const rows: {
    key: keyof typeof values;
    label: string;
    autoComplete: string;
  }[] = [
    {
      key: "current",
      label: "Current password",
      autoComplete: "current-password",
    },
    { key: "next", label: "New password", autoComplete: "new-password" },
    {
      key: "confirm",
      label: "Confirm new password",
      autoComplete: "new-password",
    },
  ];

  return (
    <form
      method="post"
      onSubmit={submit}
      className="space-y-3 max-w-sm"
      noValidate
      aria-label="Change password"
    >
      {rows.map(({ key, label, autoComplete }) => (
        <div key={key} className="space-y-1.5">
          <Label htmlFor={`pw-${key}`}>{label}</Label>
          <Input
            id={`pw-${key}`}
            type="password"
            autoComplete={autoComplete}
            className={fieldClass}
            {...field(key)}
          />
          {errors[key] && (
            <p id={`pw-${key}-error`} className="text-xs text-destructive">
              {errors[key]}
            </p>
          )}
        </div>
      ))}
      <Button type="submit" disabled={saving} className={primaryButtonClass}>
        {saving ? "Changing…" : "Change password"}
      </Button>
    </form>
  );
}
