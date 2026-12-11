"use client";

import { useState } from "react";
import Image from "next/image";

import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from "@/components/ui/dialog";

// Largest size an image takes up in the conversation
const MAX_WIDTH = 280;
const MAX_HEIGHT = 288;
// Box used for older messages saved before image sizes were stored
const FALLBACK_SIZE = 240;

interface ImageMessageProps {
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

export function ImageMessage({ src, size, senderName }: ImageMessageProps) {
  const [open, setOpen] = useState(false);
  const alt = `Image from ${senderName}`;
  // A local preview still uploading, or an image the dev/E2E server keeps in memory
  // (served through the /api proxy): nothing for the optimizer to fetch
  const unoptimized = src.startsWith("blob:") || src.startsWith("/api/");
  const display = size
    ? fitImage(size.width, size.height)
    : { width: FALLBACK_SIZE, height: FALLBACK_SIZE };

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
            unoptimized={unoptimized}
            alt={alt}
            width={size.width}
            height={size.height}
            sizes={`${display.width}px`}
            className="h-full w-full object-cover"
          />
        ) : (
          <Image
            src={src}
            unoptimized={unoptimized}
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
              unoptimized={unoptimized}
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
