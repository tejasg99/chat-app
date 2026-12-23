"use client";

import { useEffect, useState } from "react";
import { ImageOff, Loader2 } from "lucide-react";
import api from "@/lib/axios";
import { photoSrc } from "@/lib/config";
import type { PhotoInfo } from "@/lib/e2ee/payload";
import type { ApiResponse } from "@/types";
import { fitImage, ImageMessage } from "./ImageMessage";

/** Downloads an encrypted photo and opens it. The result is only ever shown as an image. */
export async function openPhoto(
  link: string,
  photo: Pick<PhotoInfo, "info" | "mime">,
): Promise<Blob> {
  const response = await fetch(photoSrc(link), { credentials: "omit" });
  if (!response.ok) throw new Error(`Photo: ${response.status}`);
  const { decryptFile } = await import("@/lib/e2ee/engine");
  const bytes = await decryptFile(new Uint8Array(await response.arrayBuffer()), photo.info);
  return new Blob([bytes], { type: photo.mime });
}

interface SealedImageProps {
  messageId: string;
  /** Link to the encrypted file */
  src: string;
  photo: PhotoInfo;
  senderName: string;
}

/** A photo in an encrypted chat: fetched as ciphertext, opened here. */
export function SealedImage({ messageId, src, photo, senderName }: SealedImageProps) {
  const [result, setResult] = useState<{ info: string; url: string | null } | null>(null);
  const { info, mime, w, h } = photo;

  useEffect(() => {
    let url: string | null = null;
    let over = false;
    // Links run out (S18): a failed one is swapped for a new one once
    openPhoto(src, { info, mime })
      .catch(async () => {
        const { data } = await api.get<ApiResponse<{ url: string }>>(
          `/messages/${messageId}/photo`,
        );
        return openPhoto(data.data!.url, { info, mime });
      })
      .then((blob) => {
        if (over) return;
        url = URL.createObjectURL(blob);
        setResult({ info, url });
      })
      .catch(() => !over && setResult({ info, url: null }));
    return () => {
      over = true;
      if (url) URL.revokeObjectURL(url);
    };
    // A refetched message has a new link to the same file: no need to load it again
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [messageId, info, mime]);

  if (result?.info === info && result.url) {
    return (
      <ImageMessage
        messageId={messageId}
        src={result.url}
        size={{ width: w, height: h }}
        senderName={senderName}
      />
    );
  }
  const failed = result?.info === info;
  return (
    <div
      role="img"
      aria-label={`Image from ${senderName}, ${failed ? "not available" : "loading"}`}
      className="flex flex-col items-center justify-center gap-2 rounded-xl bg-raised text-sm text-muted-foreground"
      style={fitImage(w, h)}
    >
      {failed ? (
        <>
          <ImageOff aria-hidden="true" className="size-4 stroke-[1.5]" />
          Photo unavailable
        </>
      ) : (
        <Loader2 aria-hidden="true" className="size-4 animate-spin" />
      )}
    </div>
  );
}
