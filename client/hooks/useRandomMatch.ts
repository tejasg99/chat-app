"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";

import { getSocket } from "@/lib/socket";
import { chatCache } from "@/lib/chatCache";
import type { IChat, MatchAck } from "@/types";

const ACK_TIMEOUT_MS = 10_000;

export type MatchState =
  | { status: "idle" }
  | { status: "searching"; since: number }
  | { status: "error"; message: string };

interface UseRandomMatchReturn {
  state: MatchState;
  /** Ask to be paired. Resolves when matched or waiting. */
  find: () => Promise<void>;
  /** Stop waiting (safe to call when not waiting) */
  cancel: () => void;
}

/**
 * Random matching over the socket. `find` pairs you with someone else who is
 * waiting, or puts you in the queue until someone asks. Either way the new
 * chat goes into the chat list cache and `onMatched` gets it.
 *
 * The server forgets you when the asking socket drops, so after a reconnect a
 * search still in progress asks again.
 */
export function useRandomMatch(onMatched: (chat: IChat) => void): UseRandomMatchReturn {
  const queryClient = useQueryClient();
  const [state, setState] = useState<MatchState>({ status: "idle" });
  const searching = useRef(false);
  const onMatchedRef = useRef(onMatched);
  useEffect(() => {
    onMatchedRef.current = onMatched;
  }, [onMatched]);

  const matched = useCallback(
    (chat: IChat) => {
      if (!searching.current) return;
      searching.current = false;
      chatCache(queryClient).upsertChat(chat);
      setState({ status: "idle" });
      onMatchedRef.current(chat);
    },
    [queryClient],
  );

  const ask = useCallback(async () => {
    let res: MatchAck;
    try {
      res = await getSocket().timeout(ACK_TIMEOUT_MS).emitWithAck("match:find");
    } catch {
      res = { ok: false, error: "Couldn't reach the server. Check your connection" };
    }
    if (!searching.current) return;
    if (!res.ok) {
      searching.current = false;
      setState({ status: "error", message: res.error });
    } else if (res.status === "matched") {
      matched(res.chat);
    }
  }, [matched]);

  const find = useCallback(async () => {
    searching.current = true;
    setState({ status: "searching", since: Date.now() });
    await ask();
  }, [ask]);

  const cancel = useCallback(() => {
    if (!searching.current) return;
    searching.current = false;
    setState({ status: "idle" });
    getSocket().emit("match:cancel");
  }, []);

  useEffect(() => {
    const socket = getSocket();
    const onFound = ({ chat }: { chat: IChat }) => matched(chat);
    const onReconnect = () => {
      if (searching.current) void ask();
    };
    socket.on("match:found", onFound);
    socket.on("connect", onReconnect);
    return () => {
      socket.off("match:found", onFound);
      socket.off("connect", onReconnect);
      // Leaving the page or closing the dialog stops the search
      if (searching.current) {
        searching.current = false;
        socket.emit("match:cancel");
      }
    };
  }, [ask, matched]);

  return { state, find, cancel };
}
