/**
 * Hooks that turn socket traffic into cache and store state. The socket is a
 * fake that records what the hooks emit and lets a test play server events.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { QueryClientProvider } from "@tanstack/react-query";
import { http, HttpResponse } from "msw";

import { queryClient } from "@/lib/queryClient";
import { chatKeys, flattenPages, inviteKeys, type MessagePages } from "@/lib/chatCache";
import { useAuthStore } from "@/stores/authStore";
import { useChatStore } from "@/stores/chatStore";
import { usePresenceStore } from "@/stores/presenceStore";
import { useOutboxStore } from "@/stores/outboxStore";
import { server } from "@/test/msw/server";
import { grace, makeChat, makeMessage, me } from "@/test/fixtures/messages";
import type { IChat, IMessage } from "@/types";

// ─── Fakes ──────────────────────────────────────────────────────────────────

const fake = vi.hoisted(() => {
  const handlers = new Map<string, Set<(...args: unknown[]) => void>>();
  const socket = {
    connected: true,
    emitted: [] as [string, unknown][],
    on(event: string, h: (...args: unknown[]) => void) {
      if (!handlers.has(event)) handlers.set(event, new Set());
      handlers.get(event)!.add(h);
    },
    off(event: string, h: (...args: unknown[]) => void) {
      handlers.get(event)?.delete(h);
    },
    emit(event: string, payload?: unknown) {
      socket.emitted.push([event, payload]);
    },
    connect: () => {},
    /** Plays an event as if the server had sent it */
    serverSends(event: string, payload?: unknown) {
      handlers.get(event)?.forEach((h) => h(payload));
    },
    listenerCount: (event: string) => handlers.get(event)?.size ?? 0,
    reset() {
      handlers.clear();
      socket.emitted = [];
      socket.connected = true;
    },
  };
  return { socket, disconnect: vi.fn(), push: vi.fn(), toast: { message: vi.fn(), error: vi.fn() } };
});

vi.mock("@/lib/socket", () => ({
  getSocket: () => fake.socket,
  disconnectSocket: fake.disconnect,
}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: fake.push }) }));
vi.mock("sonner", () => ({ toast: fake.toast }));
vi.mock("@/lib/notifications", () => ({
  showMessageNotification: vi.fn(),
  setUnreadTitle: vi.fn(),
}));

import { useRealtime } from "./useRealtime";
import { useTyping } from "./useTyping";
import { useReactions } from "./useReactions";
import { useMessages } from "./useMessages";
import { useChat, useChats } from "./useChats";
import { useLastSeen, useOnlinePresence } from "./useOnlinePresence";
import { setUnreadTitle, showMessageNotification } from "@/lib/notifications";

const wrapper = ({ children }: { children: ReactNode }) => (
  <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
);

const pages = (messages: IMessage[]): MessagePages => ({
  pages: [{ messages, nextCursor: null, hasMore: false, total: messages.length }],
  pageParams: [undefined],
});

const list = () => queryClient.getQueryData<IChat[]>(chatKeys.list) ?? [];
const messagesOf = (chatId: string) =>
  flattenPages(queryClient.getQueryData<MessagePages>(chatKeys.messages(chatId)));
const emitted = (event: string) => fake.socket.emitted.filter(([e]) => e === event).map(([, p]) => p);

beforeEach(() => {
  fake.socket.reset();
  vi.clearAllMocks();
  queryClient.clear();
  useAuthStore.setState({ user: me, accessToken: "token", status: "authenticated" });
  useChatStore.setState({ activeChatId: null });
  usePresenceStore.getState().reset();
});

afterEach(() => {
  vi.useRealTimers();
});

// ─── useRealtime ──────────────────────────────────────────────────────────────

describe("useRealtime", () => {
  const mount = () => renderHook(() => useRealtime(), { wrapper });

  it("adds an incoming message to the conversation and bumps the chat's unread count", () => {
    queryClient.setQueryData(chatKeys.list, [makeChat()]);
    queryClient.setQueryData(chatKeys.messages("c-1"), pages([]));
    mount();

    const message = makeMessage({ content: "Kettle's on" });
    act(() => fake.socket.serverSends("message:new", message));

    expect(messagesOf("c-1").map((m) => m.content)).toEqual(["Kettle's on"]);
    expect(list()[0]).toMatchObject({ unreadCount: 1, lastMessage: { content: "Kettle's on" } });
  });

  it("refetches the list when a message arrives for a chat it doesn't know", () => {
    queryClient.setQueryData(chatKeys.list, [makeChat()]);
    const spy = vi.spyOn(queryClient, "invalidateQueries");
    mount();

    act(() => fake.socket.serverSends("message:new", makeMessage({ chat: "c-unknown" })));
    expect(spy).toHaveBeenCalledWith({ queryKey: chatKeys.list });
  });

  it("clears the typing indicator of whoever just sent", () => {
    queryClient.setQueryData(chatKeys.list, [makeChat()]);
    mount();
    act(() => fake.socket.serverSends("typing:start", { chatId: "c-1", userId: grace._id, name: grace.name }));
    expect(usePresenceStore.getState().typingUsers["c-1"]).toHaveLength(1);

    act(() => fake.socket.serverSends("message:new", makeMessage()));
    expect(usePresenceStore.getState().typingUsers["c-1"] ?? []).toHaveLength(0);
  });

  it("ignores its own typing events and expires a typing indicator nobody stopped", () => {
    vi.useFakeTimers();
    mount();
    act(() => fake.socket.serverSends("typing:start", { chatId: "c-1", userId: me._id, name: me.name }));
    expect(usePresenceStore.getState().typingUsers["c-1"]).toBeUndefined();

    act(() => fake.socket.serverSends("typing:start", { chatId: "c-1", userId: grace._id, name: grace.name }));
    expect(usePresenceStore.getState().typingUsers["c-1"]).toHaveLength(1);
    act(() => vi.advanceTimersByTime(6100));
    expect(usePresenceStore.getState().typingUsers["c-1"] ?? []).toHaveLength(0);
  });

  it("marks a message deleted, updates reactions and applies edits", () => {
    const message = makeMessage({ content: "first draft" });
    queryClient.setQueryData(chatKeys.list, [makeChat({ lastMessage: message })]);
    queryClient.setQueryData(chatKeys.messages("c-1"), pages([message]));
    mount();

    act(() =>
      fake.socket.serverSends("message:reaction", {
        messageId: message._id,
        chatId: "c-1",
        reactions: [{ emoji: "🎉", reactedBy: [me._id] }],
      }),
    );
    expect(messagesOf("c-1")[0].reactions).toEqual([{ emoji: "🎉", reactedBy: [me._id] }]);

    act(() =>
      fake.socket.serverSends("message:updated", { ...message, content: "final", editedAt: "2026-01-01T11:00:00.000Z" }),
    );
    expect(messagesOf("c-1")[0].content).toBe("final");

    act(() => fake.socket.serverSends("message:deleted", { messageId: message._id, chatId: "c-1" }));
    expect(messagesOf("c-1")[0].isDeleted).toBe(true);
  });

  it("adds a chat someone else created, with a toast, and stays quiet for your own", () => {
    queryClient.setQueryData(chatKeys.list, []);
    mount();

    const group = makeChat({ _id: "g-1", type: "group", name: "Book club", createdBy: grace._id });
    act(() => fake.socket.serverSends("chat:new", group));
    expect(list().map((c) => c._id)).toEqual(["g-1"]);
    expect(fake.toast.message).toHaveBeenCalledWith("You were added to Book club");

    act(() => fake.socket.serverSends("chat:new", makeChat({ _id: "c-mine", createdBy: me._id })));
    expect(fake.toast.message).toHaveBeenCalledTimes(1);
  });

  it("seeds presence from chat members who are online", () => {
    queryClient.setQueryData(chatKeys.list, []);
    mount();
    const chat = makeChat({
      _id: "c-2",
      members: [
        { ...me, isOnline: true },
        { ...grace, isOnline: true, lastSeen: "2026-01-01T00:00:00.000Z" },
      ],
    });
    act(() => fake.socket.serverSends("chat:updated", chat));
    expect(usePresenceStore.getState().isOnline(grace._id)).toBe(true);
    expect(usePresenceStore.getState().isOnline(me._id)).toBe(false);
  });

  it("removes a chat you were taken out of, drops its pending sends and leaves it if open", () => {
    queryClient.setQueryData(chatKeys.list, [makeChat({ _id: "g-1", type: "group", name: "Book club" })]);
    useChatStore.setState({ activeChatId: "g-1" });
    useOutboxStore.setState({ byChat: { "g-1": [{ clientId: "x", chatId: "g-1" } as never] } });
    mount();

    act(() => fake.socket.serverSends("chat:removed", { chatId: "g-1" }));
    expect(list()).toEqual([]);
    expect(useOutboxStore.getState().all()).toEqual([]);
    expect(fake.push).toHaveBeenCalledWith("/chats");
    expect(fake.toast.message).toHaveBeenCalledWith("You're no longer in Book club");
  });

  it("keeps presence and blocks in step with the server", () => {
    mount();
    act(() => fake.socket.serverSends("presence:snapshot", { online: [grace._id] }));
    expect(usePresenceStore.getState().isOnline(grace._id)).toBe(true);

    act(() => fake.socket.serverSends("user:offline", { userId: grace._id, lastSeen: "2026-02-02T08:00:00.000Z" }));
    expect(usePresenceStore.getState().isOnline(grace._id)).toBe(false);
    expect(usePresenceStore.getState().lastSeen[grace._id]).toBe("2026-02-02T08:00:00.000Z");

    act(() => fake.socket.serverSends("user:online", { userId: grace._id }));
    expect(usePresenceStore.getState().isOnline(grace._id)).toBe(true);

    act(() => fake.socket.serverSends("user:blocks", { blockedUsers: [grace._id] }));
    expect(useAuthStore.getState().user?.blockedUsers).toEqual([grace._id]);
  });

  it("applies read receipts to the chat list, and your own read clears the badge", () => {
    queryClient.setQueryData(chatKeys.list, [makeChat({ unreadCount: 4 })]);
    mount();
    act(() =>
      fake.socket.serverSends("chat:read", {
        chatId: "c-1",
        userId: grace._id,
        at: "2026-01-01T12:00:00.000Z",
      }),
    );
    expect(JSON.stringify(list()[0].readStates)).toContain(grace._id);
    expect(list()[0].unreadCount).toBe(4);

    act(() =>
      fake.socket.serverSends("chat:read", { chatId: "c-1", userId: me._id, at: "2026-01-01T12:01:00.000Z" }),
    );
    expect(list()[0].unreadCount).toBe(0);
  });

  describe("message requests (S27)", () => {
    const request = () => makeChat({ createdBy: grace._id, request: "incoming", unreadCount: 1 });

    it("arrive without a toast, a notification or a number in the title", () => {
      queryClient.setQueryData(chatKeys.list, []);
      mount();
      act(() => fake.socket.serverSends("chat:new", request()));
      act(() => fake.socket.serverSends("message:new", { ...makeMessage(), request: true }));
      expect(list()[0]).toMatchObject({ request: "incoming", unreadCount: 2 });
      expect(fake.toast.message).not.toHaveBeenCalled();
      expect(showMessageNotification).not.toHaveBeenCalled();
      expect(setUnreadTitle).toHaveBeenLastCalledWith(0);
    });

    it("go quietly when deleted, and refetch their messages once accepted elsewhere", () => {
      queryClient.setQueryData(chatKeys.list, [request()]);
      const spy = vi.spyOn(queryClient, "invalidateQueries");
      mount();
      act(() => fake.socket.serverSends("chat:updated", { ...request(), request: null }));
      expect(spy).toHaveBeenCalledWith({ queryKey: chatKeys.messages("c-1") });

      queryClient.setQueryData(chatKeys.list, [request()]);
      useChatStore.setState({ activeChatId: "c-1" });
      act(() => fake.socket.serverSends("chat:removed", { chatId: "c-1" }));
      expect(fake.push).toHaveBeenCalledWith("/chats");
      expect(fake.toast.message).not.toHaveBeenCalled();
      useChatStore.setState({ activeChatId: null });
    });
  });

  it("keeps group invites current, and doesn't announce a group you joined yourself", () => {
    const invite = (chatId: string) => ({
      chatId,
      name: "Hike",
      avatar: "",
      memberCount: 3,
      invitedBy: { ...grace },
      at: "2026-01-01T00:00:00.000Z",
    });
    queryClient.setQueryData(chatKeys.list, []);
    queryClient.setQueryData(inviteKeys.list, [invite("g-1")]);
    mount();
    act(() => fake.socket.serverSends("invite:new", invite("g-2")));
    act(() => fake.socket.serverSends("invite:new", invite("g-2")));
    act(() => fake.socket.serverSends("invite:removed", { chatId: "g-1" }));
    expect(queryClient.getQueryData(inviteKeys.list)).toEqual([invite("g-2")]);

    const group = (id: string) =>
      makeChat({ _id: id, type: "group", name: "Hike", createdBy: grace._id });
    act(() => fake.socket.serverSends("chat:new", group("g-2")));
    expect(fake.toast.message).not.toHaveBeenCalled();
    act(() => fake.socket.serverSends("chat:new", group("g-3")));
    expect(fake.toast.message).toHaveBeenCalledWith("You were added to Hike");
  });

  it("forgets everything about someone whose presence is hidden (S20)", () => {
    const seen = "2026-01-02T00:00:00.000Z";
    queryClient.setQueryData(chatKeys.list, [makeChat()]);
    mount();
    act(() => fake.socket.serverSends("user:offline", { userId: grace._id, lastSeen: seen }));
    act(() => fake.socket.serverSends("user:online", { userId: grace._id }));
    act(() => fake.socket.serverSends("user:hidden", { userId: grace._id }));
    expect(usePresenceStore.getState().isOnline(grace._id)).toBe(false);
    expect(usePresenceStore.getState().lastSeen).toEqual({});
    const member = list()[0].members.find((m) => m._id === grace._id)!;
    expect([member.isOnline, member.lastSeen]).toEqual([undefined, undefined]);
  });

  it("takes privacy settings changed on another device, and what they change", () => {
    queryClient.setQueryData(chatKeys.list, [makeChat()]);
    const spy = vi.spyOn(queryClient, "invalidateQueries");
    mount();
    spy.mockClear();
    const privacy = { ...me.privacy, readReceipts: false };
    act(() => fake.socket.serverSends("user:privacy", { privacy }));
    expect(useAuthStore.getState().user?.privacy).toEqual(privacy);
    expect(spy).toHaveBeenCalledWith({ queryKey: chatKeys.list });
  });

  it("catches up on every connect, the first one included", () => {
    fake.socket.connected = false;
    const spy = vi.spyOn(queryClient, "invalidateQueries");
    mount();
    expect(spy).not.toHaveBeenCalled();

    for (let connects = 1; connects <= 2; connects++) {
      act(() => fake.socket.serverSends("connect"));
      expect(spy).toHaveBeenCalledTimes(connects * 3);
      expect(spy).toHaveBeenCalledWith({ queryKey: chatKeys.list });
      expect(spy).toHaveBeenCalledWith({ queryKey: chatKeys.allMessages });
      expect(spy).toHaveBeenCalledWith({ queryKey: inviteKeys.list });
    }
  });

  describe("a chat created before the socket first connects", () => {
    /** GET /chats answers with what `chats` holds when the request arrives, once `gate` opens */
    const serveChats = (gate: Promise<void> = Promise.resolve()) => {
      const state = { chats: [makeChat()], requests: 0 };
      server.use(
        http.get("http://api.test/api/chats", async () => {
          state.requests++;
          const data = [...state.chats];
          await gate;
          return HttpResponse.json({ success: true, data });
        }),
      );
      return state;
    };
    const mountWithList = () =>
      renderHook(
        () => {
          useRealtime();
          return useChats();
        },
        { wrapper },
      );
    const ids = () => list().map((c) => c._id).sort();

    it("appears when the list had already loaded", async () => {
      fake.socket.connected = false;
      const api = serveChats();
      mountWithList();
      await waitFor(() => expect(ids()).toEqual(["c-1"]));

      api.chats.push(makeChat({ _id: "c-2" }));
      act(() => fake.socket.serverSends("connect"));
      await waitFor(() => expect(ids()).toEqual(["c-1", "c-2"]));
      expect(api.requests).toBe(2);
    });

    it("appears when the list was still loading", async () => {
      fake.socket.connected = false;
      let open = () => {};
      const api = serveChats(new Promise((resolve) => (open = resolve)));
      mountWithList();
      await waitFor(() => expect(api.requests).toBe(1));

      api.chats.push(makeChat({ _id: "c-2" }));
      act(() => fake.socket.serverSends("connect"));
      open();
      await waitFor(() => expect(ids()).toEqual(["c-1", "c-2"]));
      expect(api.requests).toBe(2);
    });
  });

  it("shows server errors as toasts", () => {
    mount();
    act(() => fake.socket.serverSends("error", { message: "Slow down" }));
    expect(fake.toast.error).toHaveBeenCalledWith("Slow down");
  });

  it("puts the unread total in the tab title", () => {
    queryClient.setQueryData(chatKeys.list, [makeChat({ unreadCount: 2 }), makeChat({ _id: "c-2", unreadCount: 3 })]);
    mount();
    expect(setUnreadTitle).toHaveBeenLastCalledWith(5);
  });

  it("removes its listeners and disconnects on sign-out", () => {
    const { unmount } = mount();
    expect(fake.socket.listenerCount("message:new")).toBe(1);
    unmount();
    expect(fake.socket.listenerCount("message:new")).toBe(0);
    expect(fake.disconnect).toHaveBeenCalled();
    expect(setUnreadTitle).toHaveBeenLastCalledWith(0);
  });

  it("stays offline while signed out", () => {
    useAuthStore.setState({ status: "unauthenticated", user: null, accessToken: null });
    mount();
    expect(fake.socket.listenerCount("message:new")).toBe(0);
  });
});

// ─── useTyping ────────────────────────────────────────────────────────────────

describe("useTyping", () => {
  it("emits start once, repeats while typing continues, and stops after a pause", () => {
    vi.useFakeTimers();
    const { result } = renderHook(() => useTyping("c-1"));

    act(() => result.current.onTypingInput());
    act(() => result.current.onTypingInput());
    expect(emitted("typing:start")).toHaveLength(1);

    // Still typing 3+ seconds later: start again so the other side doesn't expire it
    act(() => vi.advanceTimersByTime(1500));
    act(() => result.current.onTypingInput());
    act(() => vi.advanceTimersByTime(1600));
    act(() => result.current.onTypingInput());
    expect(emitted("typing:start")).toHaveLength(2);

    act(() => vi.advanceTimersByTime(2100));
    expect(emitted("typing:stop")).toEqual([{ chatId: "c-1" }]);
  });

  it("stops when the chat is left mid-typing, and only once", () => {
    const { result, unmount } = renderHook(() => useTyping("c-1"));
    act(() => result.current.onTypingInput());
    unmount();
    expect(emitted("typing:stop")).toHaveLength(1);
    act(() => result.current.stopTyping());
    expect(emitted("typing:stop")).toHaveLength(1);
  });
});

// ─── useReactions ─────────────────────────────────────────────────────────────

describe("useReactions", () => {
  it("toggles optimistically and tells the server", () => {
    const message = makeMessage();
    queryClient.setQueryData(chatKeys.messages("c-1"), pages([message]));
    const { result } = renderHook(() => useReactions("c-1"), { wrapper });

    act(() => result.current.handleReact(message._id, "👍"));
    expect(messagesOf("c-1")[0].reactions).toEqual([{ emoji: "👍", reactedBy: [me._id] }]);
    expect(emitted("message:react")).toEqual([{ messageId: message._id, chatId: "c-1", emoji: "👍" }]);

    act(() => result.current.handleReact(message._id, "👍"));
    expect(messagesOf("c-1")[0].reactions).toEqual([]);
  });

  it("does nothing for a message it hasn't loaded", () => {
    queryClient.setQueryData(chatKeys.messages("c-1"), pages([]));
    const { result } = renderHook(() => useReactions("c-1"), { wrapper });
    act(() => result.current.handleReact("m-missing", "👍"));
    expect(emitted("message:react")).toEqual([]);
  });
});

// ─── Queries ──────────────────────────────────────────────────────────────────

describe("useMessages and useChat", () => {
  it("loads history oldest first and pages back with the cursor", async () => {
    const older = makeMessage({ content: "older" });
    const newer = makeMessage({ content: "newer" });
    server.use(
      http.get("http://api.test/api/chats/c-1/messages", ({ request }) => {
        const cursor = new URL(request.url).searchParams.get("cursor");
        const data = cursor
          ? { messages: [older], nextCursor: null, hasMore: false, total: 2 }
          : { messages: [newer], nextCursor: newer._id, hasMore: true, total: 2 };
        return HttpResponse.json({ success: true, data });
      }),
    );

    const { result } = renderHook(() => useMessages("c-1"), { wrapper });
    await waitFor(() => expect(result.current.messages.map((m) => m.content)).toEqual(["newer"]));
    expect(result.current.hasMore).toBe(true);

    await act(() => result.current.loadOlder());
    await waitFor(() => expect(result.current.messages.map((m) => m.content)).toEqual(["older", "newer"]));
    expect(result.current.hasMore).toBe(false);
  });

  it("lets a refetch finish before it loads an older page", async () => {
    const [older, newer, missed] = [makeMessage(), makeMessage(), makeMessage()];
    let newest = [newer];
    let gate = Promise.resolve();
    server.use(
      http.get("http://api.test/api/chats/c-1/messages", async ({ request }) => {
        if (new URL(request.url).searchParams.get("cursor")) {
          return HttpResponse.json({
            success: true,
            data: { messages: [older], nextCursor: null, hasMore: false, total: 3 },
          });
        }
        await gate;
        return HttpResponse.json({
          success: true,
          data: { messages: newest, nextCursor: newer._id, hasMore: true, total: 3 },
        });
      }),
    );
    const { result } = renderHook(() => useMessages("c-1"), { wrapper });
    await waitFor(() => expect(result.current.hasMore).toBe(true));

    // Catching up after a connect when the user scrolls to the top
    let open = () => {};
    gate = new Promise((resolve) => (open = resolve));
    newest = [missed, newer];
    act(() => void queryClient.invalidateQueries({ queryKey: chatKeys.messages("c-1") }));
    await act(async () => {
      const loading = result.current.loadOlder();
      open();
      await loading;
    });
    await waitFor(() =>
      expect(result.current.messages.map((m) => m._id)).toEqual([older._id, newer._id, missed._id]),
    );
  });

  it("finds one chat in the list", async () => {
    server.use(
      http.get("http://api.test/api/chats", () =>
        HttpResponse.json({ success: true, data: [makeChat(), makeChat({ _id: "c-2" })] }),
      ),
    );
    const { result } = renderHook(() => useChat("c-2"), { wrapper });
    await waitFor(() => expect(result.current.chat?._id).toBe("c-2"));
    expect(result.current.isLoading).toBe(false);
  });
});

// ─── Presence ─────────────────────────────────────────────────────────────────

describe("useOnlinePresence and useLastSeen", () => {
  const graceUser = { ...grace, isOnline: true, lastSeen: "2026-01-01T00:00:00.000Z" };

  it("trusts live presence, not the fetched isOnline flag", () => {
    const { result } = renderHook(() => useOnlinePresence(graceUser));
    expect(result.current).toBe(false);
    act(() => usePresenceStore.getState().setOnline(grace._id));
    expect(result.current).toBe(true);
  });

  it("prefers a live last-seen over the fetched one", () => {
    const { result } = renderHook(() => useLastSeen(graceUser));
    expect(result.current).toBe("2026-01-01T00:00:00.000Z");
    act(() => usePresenceStore.getState().setOffline(grace._id, "2026-03-03T09:00:00.000Z"));
    expect(result.current).toBe("2026-03-03T09:00:00.000Z");
  });

  it("is false and empty without a user", () => {
    expect(renderHook(() => useOnlinePresence(null)).result.current).toBe(false);
    expect(renderHook(() => useLastSeen(undefined)).result.current).toBeUndefined();
  });
});
