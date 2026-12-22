"use client";

import { useRef, useState } from "react";
import Image from "next/image";
import { ImageOff } from "lucide-react";

import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from "@/components/ui/dialog";
import api from "@/lib/axios";
import { photoSrc } from "@/lib/config";
import type { ApiResponse } from "@/types";

// Largest size an image takes up in the conversation
const MAX_WIDTH = 280;
const MAX_HEIGHT = 288;
// Box used for older messages saved before image sizes were stored
const FALLBACK_SIZE = 240;
// A new link that fails this soon isn't an expired one: the photo is gone
const RENEW_AGAIN_MS = 60_000;

interface ImageMessageProps {
  messageId: string;
  src: string;
  /** Pixel size from the upload, when known */
  size?: { width: number; height: number } | null;
  senderName: string;
}

/** Scales the image down to fit the bubble while keeping its aspect ratio. */
export function fitImage(width: number, height: number) {
  const scale = Math.min(1, MAX_WIDTH / width, MAX_HEIGHT / height);
  return {
    width: Math.max(1, Math.round(width * scale)),
    height: Math.max(1, Math.round(height * scale)),
  };
}

/**
 * A photo in a conversation. Its link runs out after a while (S18), so when it stops
 * loading this asks for a new one before giving up. Never through /_next/image: that
 * keeps copies, and the link is the reader's own.
 */
export function ImageMessage({ messageId, src: given, size, senderName }: ImageMessageProps) {
  const [renewed, setRenewed] = useState<{ given: string; url: string | null } | null>(null);
  const renewedAt = useRef(0);
  const current = renewed?.given === given ? renewed.url : given;
  const src = current === null ? null : photoSrc(current);

  async function renew() {
    if (given.startsWith("blob:") || Date.now() - renewedAt.current < RENEW_AGAIN_MS) {
      setRenewed({ given, url: null });
      return;
    }
    renewedAt.current = Date.now();
    try {
      const { data } = await api.get<ApiResponse<{ url: string }>>(`/messages/${messageId}/photo`);
      setRenewed({ given, url: data.data?.url ?? null });
    } catch {
      setRenewed({ given, url: null });
    }
  }

  const [open, setOpen] = useState(false);
  const alt = `Image from ${senderName}`;
  const display = size
    ? fitImage(size.width, size.height)
    : { width: FALLBACK_SIZE, height: FALLBACK_SIZE };

  if (src === null) {
    return (
      <div
        role="img"
        aria-label={`${alt}, not available`}
        className="flex flex-col items-center justify-center gap-2 rounded-xl bg-raised text-sm text-muted-foreground"
        style={{ width: display.width, height: display.height }}
      >
        <ImageOff aria-hidden="true" className="size-4 stroke-[1.5]" />
        {display.width >= 120 && "Photo unavailable"}
      </div>
    );
  }

  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        aria-label={`Open image from ${senderName}`}
        className="relative block cursor-zoom-in overflow-hidden rounded-xl bg-raised outline-none focus-visible:ring-2 focus-visible:ring-ring"
        style={{ width: display.width, height: display.height }}
      >
        {size ? (
          <Image
            src={src}
            unoptimized
            onError={() => void renew()}
            alt={alt}
            width={size.width}
            height={size.height}
            sizes={`${display.width}px`}
            className="h-full w-full object-cover"
          />
        ) : (
          <Image
            src={src}
            unoptimized
            onError={() => void renew()}
            alt={alt}
            fill
            sizes={`${FALLBACK_SIZE}px`}
            className="object-cover"
          />
        )}
      </button>

      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="w-auto max-w-[95vw] border-0 bg-transparent p-0 shadow-none sm:max-w-[95vw] [&>[data-slot=dialog-close]]:bg-black/50 [&>[data-slot=dialog-close]]:text-white">
          <DialogTitle className="sr-only">{alt}</DialogTitle>
          <DialogDescription className="sr-only">
            Full-size image. Press Escape to close.
          </DialogDescription>
          <div className="relative h-[85vh] w-[90vw]">
            <Image
              src={src}
              unoptimized
              alt={alt}
              fill
              sizes="90vw"
              className="object-contain"
            />
          </div>
        </DialogContent>
      </Dialog>
    </>
  );
}
