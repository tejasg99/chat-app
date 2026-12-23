"use client";

import { useQuery } from "@tanstack/react-query";
import { encryption } from "@/lib/encryption";
import { useEncryptionStore } from "@/stores/encryptionStore";

/** The number you and someone else can compare, and whether theirs changed. */
export function useSafety(peerId: string | undefined, enabled = true) {
  const ready = useEncryptionStore((s) => s.status === "ready");
  const version = useEncryptionStore((s) => s.version);
  return useQuery({
    // Asked again whenever keys or identities changed; the old answer shows meanwhile
    queryKey: ["safety", peerId, version],
    queryFn: () => encryption("safety", peerId!),
    enabled: enabled && ready && !!peerId,
    placeholderData: (before, query) => (query?.queryKey[1] === peerId ? before : undefined),
    gcTime: 60_000,
    retry: false,
  });
}
