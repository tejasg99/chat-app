import { describe, it, expect, beforeEach, vi } from "vitest";
import type { IMessage, SendMessageAck } from "@/types";

// A fake socket that records sends and lets each test answer them
type Ack = (err: Error | null, res?: SendMessageAck) => void;
const sent: { payload: { clientId: string; content: string; chatId: string }; ack: Ack }[] = [];
const emitted: { event: string; data: unknown }[] = [];
vi.mock("@/lib/socket", () => ({
  getSocket: () => ({
    timeout: () => ({
      emit: (_event: string, payload: (typeof sent)[number]["payload"], ack: Ack) =>
        sent.push({ payload, ack }),
    }),
    emit: (event: string, data: unknown) => emitted.push({ event, data }),
  }),
}));

const { sendText, retryMessage, retryFailed, markChatRead } = await import("./messaging");
const { queryClient } = await import("./queryClient");
const { chatKeys, flattenPages } = await import("./chatCache");
const { useOutboxStore } = await import("@/stores/outboxStore");
const { useAuthStore } = await import("@/stores/authStore");
const { me, makeChat, makeMessage } = await import("@/test/fixtures/messages");

const savedCopy = (clientId: string, content: string): IMessage =>
  makeMessage({ chat: "c-1", clientId, content, sender: { _id: me._id, name: me.name } });

const outbox = () => useOutboxStore.getState().byChat["c-1"] ?? [];

beforeEach(() => {
  vi.useFakeTimers();
  sent.length = 0;
  emitted.length = 0;
  queryClient.clear();
  useOutboxStore.setState({ byChat: {} });
  useAuthStore.setState({ user: me, status: "authenticated" });
  queryClient.setQueryData(chatKeys.list, [makeChat({ unreadCount: 2 })]);
  queryClient.setQueryData(chatKeys.messages("c-1"), {
    pageParams: [undefined],
    pages: [{ messages: [], nextCursor: null, hasMore: false, total: 0 }],
  });
});

describe("sendText", () => {
  it("shows the message as sending, then swaps in the server's copy on ack", () => {
    sendText("c-1", "hello", null);
    expect(outbox()).toEqual([expect.objectContaining({ content: "hello", status: "sending" })]);

    const [{ payload, ack }] = sent;
    expect(payload).toMatchObject({ chatId: "c-1", content: "hello" });
    ack(null, { ok: true, message: savedCopy(payload.clientId, "hello") });

    const messages = flattenPages(queryClient.getQueryData(chatKeys.messages("c-1")));
    expect(messages.map((m) => m.clientId)).toEqual([payload.clientId]);
    expect(queryClient.getQueryData<{ lastMessage: IMessage }[]>(chatKeys.list)![0].lastMessage.content).toBe("hello");

    vi.runAllTimers();
    expect(outbox()).toEqual([]);
  });

  it("marks it failed when the server refuses or doesn't answer", () => {
    sendText("c-1", "a", null);
    sendText("c-1", "b", null);
    sent[0].ack(null, { ok: false, error: "You are not a member of this chat" });
    sent[1].ack(new Error("operation has timed out"));

    expect(outbox().map((m) => [m.status, m.error])).toEqual([
      ["failed", "You are not a member of this chat"],
      ["failed", "No connection"],
    ]);
  });

  it("a late timeout doesn't fail a message the broadcast already confirmed", () => {
    sendText("c-1", "hi", null);
    const { payload, ack } = sent[0];
    // message:new got here first (handled by confirmMessage), then the ack timed out
    ack(null, { ok: true, message: savedCopy(payload.clientId, "hi") });
    ack(new Error("timeout"));
    expect(outbox()[0]?.status).not.toBe("failed");
  });
});

describe("retrying", () => {
  it("resends with the same clientId so the server can de-duplicate", () => {
    sendText("c-1", "again", null);
    sent[0].ack(new Error("timeout"));
    retryMessage(sent[0].payload.clientId);

    expect(sent).toHaveLength(2);
    expect(sent[1].payload.clientId).toBe(sent[0].payload.clientId);
    expect(outbox()[0].status).toBe("sending");
  });

  it("retryFailed resends only failed messages", () => {
    sendText("c-1", "stuck", null);
    sendText("c-1", "failed", null);
    sent[1].ack(new Error("timeout"));
    retryFailed();

    expect(sent.map((s) => s.payload.content)).toEqual(["stuck", "failed", "failed"]);
  });
});

describe("markChatRead", () => {
  it("tells the server and clears the badge right away", () => {
    markChatRead("c-1");
    expect(emitted).toEqual([{ event: "message:read", data: { chatId: "c-1" } }]);
    expect(queryClient.getQueryData<{ unreadCount: number }[]>(chatKeys.list)![0].unreadCount).toBe(0);
  });
});
