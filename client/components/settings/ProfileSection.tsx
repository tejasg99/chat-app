"use client";

import { useState } from "react";
import { toast } from "sonner";
import api from "@/lib/axios";
import { UPLOAD_TIMEOUT_MS } from "@/lib/config";
import { apiErrorMessage } from "@/lib/errors";
import { imageFileError } from "@/lib/messaging";
import { useAuthStore } from "@/stores/authStore";
import type { ApiResponse, IUser } from "@/types";
import { ImageUploadButton } from "@/components/shared/ImageUploadButton";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Button } from "@/components/ui/button";
import {
  SettingsSection,
  fieldClass,
  primaryButtonClass,
} from "./SettingsSection";

export function ProfileSection() {
  const user = useAuthStore((s) => s.user);
  const updateUser = useAuthStore((s) => s.updateUser);
  const [name, setName] = useState(user?.name ?? "");
  const [saving, setSaving] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [preview, setPreview] = useState<string | undefined>(undefined);

  if (!user) return null;
  const trimmed = name.trim();
  const nameError =
    trimmed.length < 2
      ? "Name must be at least 2 characters"
      : trimmed.length > 50
        ? "Name can be at most 50 characters"
        : null;

  async function saveName(e: React.FormEvent) {
    e.preventDefault();
    if (nameError || trimmed === user?.name) return;
    setSaving(true);
    try {
      const { data } = await api.patch<ApiResponse<IUser>>("/users/me", {
        name: trimmed,
      });
      if (data.data) updateUser({ name: data.data.name });
    } catch (error) {
      toast.error(apiErrorMessage(error, "Couldn't save your name. Try again"));
    } finally {
      setSaving(false);
    }
  }

  async function changeAvatar(file: File) {
    const error = imageFileError(file);
    if (error) return void toast.error(error);
    setPreview(URL.createObjectURL(file));
    setUploading(true);
    try {
      const form = new FormData();
      form.append("avatar", file);
      const { data } = await api.post<ApiResponse<IUser>>(
        "/users/me/avatar",
        form,
        {
          headers: { "Content-Type": "multipart/form-data" },
        timeout: UPLOAD_TIMEOUT_MS,
        },
      );
      if (data.data) updateUser({ avatar: data.data.avatar });
    } catch (error) {
      toast.error(apiErrorMessage(error, "Couldn't upload your photo. Try again"));
    } finally {
      setPreview(undefined);
      setUploading(false);
    }
  }

  return (
    <SettingsSection
      id="profile"
      title="Profile"
      description="How other people see you"
    >
      <div className="flex flex-col gap-6 sm:flex-row sm:items-start">
        <ImageUploadButton
          onFileSelect={changeAvatar}
          isUploading={uploading}
          previewUrl={preview ?? user.avatar}
          name={user.name}
          size="md"
        />
        <form method="post" onSubmit={saveName} className="flex-1 space-y-4" noValidate>
          <div className="space-y-1.5">
            <Label htmlFor="settings-name">Display name</Label>
            <Input
              id="settings-name"
              value={name}
              onChange={(e) => setName(e.target.value)}
              aria-invalid={!!nameError}
              aria-describedby={nameError ? "settings-name-error" : undefined}
              className={fieldClass}
            />
            {nameError && (
              <p id="settings-name-error" className="text-xs text-destructive">
                {nameError}
              </p>
            )}
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="settings-email">Email</Label>
            <Input
              id="settings-email"
              value={user.email}
              readOnly
              disabled
              className={fieldClass}
            />
          </div>
          <Button
            type="submit"
            disabled={saving || !!nameError || trimmed === user.name}
            className={primaryButtonClass}
          >
            {saving ? "Saving…" : "Save"}
          </Button>
        </form>
      </div>
    </SettingsSection>
  );
}
