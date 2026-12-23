"use client";

import { useState } from "react";
import Link from "next/link";
import { toast } from "sonner";
import { Lock, LockOpen, ShieldCheck } from "lucide-react";
import api from "@/lib/axios";
import { encryption } from "@/lib/encryption";
import { apiErrorMessage } from "@/lib/errors";
import { chatCache } from "@/lib/chatCache";
import { queryClient } from "@/lib/queryClient";
import { useSafety } from "@/hooks/useSafety";
import { useAuthStore } from "@/stores/authStore";
import { Button } from "@/components/ui/button";
import type { ApiResponse, IChat, IPublicUser } from "@/types";

/** Asks first: it can't be turned off again. */
export async function turnOnEncryption(chat: IChat, name: string): Promise<void> {
  const sure = window.confirm(
    `Encrypt this chat? From now on only you and ${name} can read new messages. Earlier ones stay as they are. This can't be turned off.`,
  );
  if (!sure) return;
  try {
    const { data } = await api.post<ApiResponse<IChat>>(`/chats/${chat._id}/encryption`);
    if (data.data) chatCache(queryClient).upsertChat(data.data);
  } catch (error) {
    toast.error(apiErrorMessage(error, "Couldn't turn on encryption. Try again"));
  }
}

/** The number to compare with someone, and whether you have. */
export function SecurityNumber({ peer }: { peer: IPublicUser }) {
  const { data: safety } = useSafety(peer._id);
  const [busy, setBusy] = useState(false);

  async function verify() {
    setBusy(true);
    try {
      await encryption("verifyPeer", peer._id);
      toast.success(`${peer.name} is verified`);
    } catch (error) {
      toast.error((error as Error).message);
    } finally {
      setBusy(false);
    }
  }

  if (!safety?.number) return null;
  return (
    <>
      <p className="text-sm text-muted-foreground">
        To be sure it&apos;s really {peer.name}, compare this security number with theirs, in
        person or on a call. Both should be the same.
      </p>
      <p
        aria-label="Security number"
        className="grid grid-cols-4 gap-x-3 gap-y-1 rounded-lg bg-raised p-3 text-center font-mono text-sm text-foreground tabular-nums"
      >
        {safety.number.match(/.{5}/g)?.map((group, i) => (
          <span key={i}>{group}</span>
        ))}
      </p>
      {safety.verified ? (
        <p className="flex items-center gap-2 text-sm text-foreground">
          <ShieldCheck aria-hidden="true" className="size-4 stroke-[1.5]" />
          You verified {peer.name}
        </p>
      ) : (
        <Button variant="outline" size="sm" disabled={busy} onClick={() => void verify()}>
          They match
        </Button>
      )}
    </>
  );
}

/** A member's security number, below their profile in an encrypted group. */
export function MemberSecurity({ peer }: { peer: IPublicUser }) {
  return (
    <section
      aria-label="Security number"
      className="space-y-3 border-t border-border px-4 py-5 empty:hidden"
    >
      <SecurityNumber peer={peer} />
    </section>
  );
}

/** Encryption in the details panel of a direct chat: on or off, and the number to compare. */
export function EncryptionDetails({ chat, peer }: { chat: IChat; peer: IPublicUser }) {
  const setUp = useAuthStore((s) => s.user?.e2ee === true);
  const on = !!chat.encryptedAt;

  return (
    <section aria-labelledby="chat-encryption" className="space-y-3 border-t border-border px-4 py-5">
      <h3
        id="chat-encryption"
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
        <>
          <p className="text-sm text-muted-foreground">
            Messages and photos are encrypted on your devices. Our server still sees who writes to
            whom, when, how large messages are, and reactions.
          </p>
          <SecurityNumber peer={peer} />
        </>
      ) : chat.canEncrypt ? (
        <>
          <p className="text-sm text-muted-foreground">
            Our server can read messages in this chat. You both have encryption set up, so you can
            turn it on.
          </p>
          <Button variant="outline" size="sm" onClick={() => void turnOnEncryption(chat, peer.name)}>
            Turn on encryption
          </Button>
        </>
      ) : (
        <p className="text-sm text-muted-foreground">
          Our server can read messages in this chat.{" "}
          {setUp ? (
            `${peer.name} needs to set up encrypted chats before you can turn it on.`
          ) : (
            <>
              <Link
                href="/settings#encryption-title"
                className="text-foreground underline underline-offset-2"
              >
                Set up encrypted chats
              </Link>{" "}
              to change that.
            </>
          )}
        </p>
      )}
    </section>
  );
}
