"use client";

import { useEffect, useMemo } from "react";
import {
  openSealed,
  readable,
  sealedFrom,
  type Readable,
} from "@/lib/encryption";
import { useEncryptionStore } from "@/stores/encryptionStore";
import type { IMessage, IReplyTo } from "@/types";

/**
 * A message as this device can read it. Encrypted ones are opened the first time they're
 * shown, and tried again when new keys arrive. Everything else comes back as it was.
 */
export function useReadable<T extends IMessage | (IReplyTo & { chat: string })>(
  message: T,
): Readable<T>;
export function useReadable<T extends IMessage | (IReplyTo & { chat: string })>(
  message: T | null,
): Readable<T> | null;
export function useReadable(message: IMessage | (IReplyTo & { chat: string }) | null) {
  const sealed = message && !message.isDeleted ? sealedFrom(message) : null;
  const status = useEncryptionStore((s) => s.status);
  // Only messages still waiting care about new keys
  const version = useEncryptionStore((s) =>
    sealed && s.opened[sealed.id]?.opened.status !== "open" ? s.version : 0,
  );
  const known = useEncryptionStore((s) => (sealed ? s.opened[sealed.id] : undefined));
  const ciphertext = sealed?.ciphertext;

  useEffect(() => {
    if (!sealed || status !== "ready") return;
    openSealed(sealed).catch(() => {}); // Tried again with the next change
    // `sealed` is a new object each time; its id and ciphertext say all there is
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sealed?.id, ciphertext, status, version]);

  return useMemo(
    () =>
      message && readable(message, { status, opened: known ? { [message._id]: known } : {} }),
    [message, status, known],
  );
}
