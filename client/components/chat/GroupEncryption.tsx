"use client";

import { useState } from "react";
import Link from "next/link";
import { Lock, LockOpen } from "lucide-react";
import { toast } from "sonner";
import { failureMessage } from "@/lib/errors";
import { encryptGroup } from "@/lib/groups";
import { listNames } from "@/lib/systemMessage";
import { useAuthStore } from "@/stores/authStore";
import { useEncryptionStore } from "@/stores/encryptionStore";
import { Button } from "@/components/ui/button";
import type { IChat } from "@/types";

/** Asks first, with everyone's names: this device vouches for them, and it stays on. */
export async function turnOnGroupEncryption(chat: IChat): Promise<void> {
  if (useEncryptionStore.getState().status !== "ready") {
    toast.error("Unlock encrypted chats in Settings first");
    return;
  }
  const me = useAuthStore.getState().user?._id;
  const others = [...chat.members, ...(chat.invited ?? [])].filter((p) => p._id !== me);
  const sure = window.confirm(
    `Encrypt this group? From now on only you, ${listNames(others.map((p) => p.name))} can read new messages, its name and its photo. Earlier messages stay as they are, and people who join later can't read what came before. This can't be turned off.`,
  );
  if (!sure) return;
  try {
    const keptPhoto = await encryptGroup(chat);
    if (!keptPhoto) toast.message("The group is encrypted. Its photo couldn't be kept, so add it again");
  } catch (error) {
    toast.error(failureMessage(error, "Couldn't turn on encryption. Try again"));
  }
}

/** Encryption in a group's details: on or off, and what it's waiting for. */
export function GroupEncryption({ chat }: { chat: IChat }) {
  const me = useAuthStore((s) => s.user);
  const [busy, setBusy] = useState(false);
  const on = !!chat.encryptedAt;
  const isAdmin = !!me && chat.admins.includes(me._id);
  const waitsFor = (chat.encryptionWaitsFor ?? []).filter((p) => p._id !== me?._id);
  const waitsForMe = !!chat.encryptionWaitsFor && waitsFor.length < chat.encryptionWaitsFor.length;

  async function turnOn() {
    setBusy(true);
    await turnOnGroupEncryption(chat);
    setBusy(false);
  }

  return (
    <section
      aria-labelledby="group-encryption"
      className="mt-4 space-y-3 border-t border-border px-4 py-5"
    >
      <h3
        id="group-encryption"
        className="flex items-center gap-2 text-sm font-medium text-foreground"
      >
        {on ? (
          <Lock aria-hidden="true" className="size-4 stroke-[1.5]" />
        ) : (
          <LockOpen aria-hidden="true" className="size-4 stroke-[1.5]" />
        )}
        {on ? "Encrypted" : "Not encrypted"}
      </h3>
      {on ? (
        <p className="text-sm text-muted-foreground">
          Messages, photos and the group&apos;s name are encrypted on your devices. Our server still
          sees who is in the group, who writes and when, and reactions. People who join can&apos;t
          read what came before. Open a member to compare security numbers.
        </p>
      ) : (
        <div className="space-y-3 text-sm text-muted-foreground">
          <p>Our server can read messages in this group.</p>
          {chat.canEncrypt ? (
            <Button variant="outline" size="sm" disabled={busy} onClick={() => void turnOn()}>
              {busy ? "Turning on…" : "Turn on encryption"}
            </Button>
          ) : isAdmin ? (
            <>
              {waitsForMe && (
                <p>
                  <Link
                    href="/settings#encryption-title"
                    className="text-foreground underline underline-offset-2"
                  >
                    Set up encrypted chats
                  </Link>{" "}
                  to change that.
                </p>
              )}
              {waitsFor.length > 0 && (
                <p>
                  {listNames(waitsFor.map((p) => p.name))}{" "}
                  {waitsFor.length === 1 ? "needs" : "need"} to set up encrypted chats, with an
                  up-to-date app, before you can turn it on.
                </p>
              )}
            </>
          ) : (
            <p>An admin can turn on encryption once everyone has it set up.</p>
          )}
        </div>
      )}
    </section>
  );
}
