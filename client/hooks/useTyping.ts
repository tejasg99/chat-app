"use client";

import { useRef, useCallback, useEffect } from "react";
import { getSocket } from "@/lib/socket";

// Stop after this long without a keystroke
const STOP_DELAY_MS = 2000;
// Repeat "typing" this often while typing, so receivers can expire a stale
// indicator (see TYPING_TTL_MS in useRealtime) without cutting off long typing
const REPEAT_MS = 3000;

interface UseTypingReturn {
  onTypingInput: () => void;
  stopTyping: () => void;
}

export function useTyping(chatId: string): UseTypingReturn {
  const isTypingRef = useRef(false);
  const lastStartRef = useRef(0);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const stopTyping = useCallback(() => {
    if (timerRef.current) clearTimeout(timerRef.current);
    if (!isTypingRef.current) return;
    isTypingRef.current = false;
    getSocket().emit("typing:stop", { chatId });
  }, [chatId]);

  const onTypingInput = useCallback(() => {
    const now = Date.now();
    if (!isTypingRef.current || now - lastStartRef.current > REPEAT_MS) {
      isTypingRef.current = true;
      lastStartRef.current = now;
      getSocket().emit("typing:start", { chatId });
    }

    // Reset the inactivity timer on every keystroke
    if (timerRef.current) clearTimeout(timerRef.current);
    timerRef.current = setTimeout(stopTyping, STOP_DELAY_MS);
  }, [chatId, stopTyping]);

  // Stop if we navigate away mid-typing
  useEffect(() => stopTyping, [stopTyping]);

  return { onTypingInput, stopTyping };
}
