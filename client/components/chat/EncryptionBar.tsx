"use client";

import Link from "next/link";
import { toast } from "sonner";
import { Lock, ShieldAlert } from "lucide-react";
import { encryption, pokeEncryption } from "@/lib/encryption";
import { useSafety } from "@/hooks/useSafety";
import { useEncryptionStore } from "@/stores/encryptionStore";
import { Button } from "@/components/ui/button";
import type { IPublicUser } from "@/types";
import { useDetailsPanel } from "./DetailsPanel";

/** Why this device can't write in an encrypted chat, or null when it can. */
export function useLockedOut(encrypted: boolean): "unsupported" | "locked" | "error" | null {
  const status = useEncryptionStore((s) => s.status);
  if (!encrypted || status === "ready" || status === "starting") return null;
  return status === "off" ? "locked" : status;
}

const REASONS = {
  unsupported:
    "This chat is encrypted, and this browser can't open it. Use a current browser over https.",
  locked: "This chat is encrypted. Unlock encrypted chats on this device to read and write here.",
  error: "Encrypted chats couldn't start. Check your connection.",
};

/** In place of the composer while this device has no keys. */
export function LockedComposer({ reason }: { reason: keyof typeof REASONS }) {
  return (
    <div className="shrink-0 px-4 pt-1 pb-4">
      <div className="mx-auto flex max-w-3xl flex-wrap items-center gap-3 rounded-2xl border border-border bg-card px-4 py-3">
        <Lock aria-hidden="true" className="size-4 shrink-0 stroke-[1.5] text-muted-foreground" />
        <p className="min-w-0 flex-1 basis-56 text-sm text-foreground">{REASONS[reason]}</p>
        {reason === "locked" && (
          <Button size="sm" asChild>
            <Link href="/settings#encryption-title">Unlock</Link>
          </Button>
        )}
        {reason === "error" && (
          <Button size="sm" onClick={pokeEncryption}>
            Try again
          </Button>
        )}
      </div>
    </div>
  );
}

/** Shown above the composer when the other person's identity isn't the one you knew. */
export function KeyChangeBar({ peer }: { peer: IPublicUser }) {
  const { data } = useSafety(peer._id);
  const details = useDetailsPanel();
  if (!data?.changed && !data?.blocked) return null;

  async function accept() {
    try {
      await encryption("acceptPeer", peer._id);
    } catch (error) {
      toast.error((error as Error).message);
    }
  }

  return (
    <div role="alert" className="shrink-0 px-4 pt-1 pb-2">
      <div className="mx-auto flex max-w-3xl flex-wrap items-center gap-3 rounded-2xl border border-destructive/40 bg-card px-4 py-3">
        <ShieldAlert aria-hidden="true" className="size-4 shrink-0 stroke-[1.5] text-destructive" />
        <p className="min-w-0 flex-1 basis-56 text-sm text-foreground">
          {data.blocked
            ? `${peer.name}'s security number changed since you verified it. Nothing is sent until you check it.`
            : `${peer.name}'s security number changed.`}{" "}
          <span className="text-muted-foreground">
            They may have started over, or someone could be posing as them. Ask them another way.
          </span>
        </p>
        <Button size="sm" variant="ghost" onClick={() => void accept()}>
          {data.blocked ? "Send anyway" : "OK"}
        </Button>
        <Button size="sm" onClick={() => details.setOpen(true)}>
          Compare numbers
        </Button>
      </div>
    </div>
  );
}
