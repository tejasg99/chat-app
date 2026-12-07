import { describe, it, expect } from "vitest";
import {
  addMessage,
  applyDeletedPreview,
  applyNewMessage,
  applyReceipt,
  flattenPages,
  markDeleted,
  upsertChat,
  type MessagePages,
} from "./chatCache";
import { grace, makeChat, makeMessage, me } from "@/test/fixtures/messages";

const T = (minute: number) => `2026-01-01T10:${String(minute).padStart(2, "0")}:00.000Z`;
const opts = { currentUserId: me._id, viewing: false };

const pages = (...messages: ReturnType<typeof makeMessage>[][]): MessagePages => ({
  pageParams: messages.map((_, i) => (i === 0 ? undefined : `cursor-${i}`)),
  pages: messages.map((m) => ({ messages: m, nextCursor: null, hasMore: false, total: 0 })),
});

describe("applyNewMessage", () => {
  const older = makeChat({ _id: "c-old", lastMessage: makeMessage({ createdAt: T(1) }) });
  const target = makeChat({ _id: "c-1", lastMessage: makeMessage({ createdAt: T(0) }) });

  it("moves the chat to the top, updates the preview and counts it unread", () => {
    const incoming = makeMessage({ chat: "c-1", createdAt: T(5), content: "new!" });
    const list = applyNewMessage([older, target], incoming, opts)!;

    expect(list.map((c) => c._id)).toEqual(["c-1", "c-old"]);
    expect(list[0].lastMessage?.content).toBe("new!");
    expect(list[0].unreadCount).toBe(1);
  });

  it("doesn't count your own messages or the chat you're looking at", () => {
    const mine = makeMessage({ chat: "c-1", sender: { _id: me._id, name: me.name }, createdAt: T(5) });
    expect(applyNewMessage([target], mine, opts)![0].unreadCount).toBe(0);

    const theirs = makeMessage({ chat: "c-1", createdAt: T(6) });
    expect(applyNewMessage([target], theirs, { ...opts, viewing: true })![0].unreadCount).toBe(0);
  });

  it("is idempotent for the same message", () => {
    const incoming = makeMessage({ chat: "c-1", createdAt: T(5) });
    const once = applyNewMessage([target], incoming, opts)!;
    expect(applyNewMessage(once, incoming, opts)![0].unreadCount).toBe(1);
  });

  it("records that the sender read it and who it was delivered to", () => {
    const incoming = { ...makeMessage({ chat: "c-1", createdAt: T(5) }), deliveredTo: [me._id] };
    const [chat] = applyNewMessage([target], incoming, opts)!;

    expect(chat.readStates).toEqual(
      expect.arrayContaining([
        { user: grace._id, lastReadAt: T(5), lastDeliveredAt: T(5) },
        { user: me._id, lastReadAt: null, lastDeliveredAt: T(5) },
      ]),
    );
  });

  it("returns undefined for a chat we don't have, so the list gets refetched", () => {
    expect(applyNewMessage([older], makeMessage({ chat: "c-unknown" }), opts)).toBeUndefined();
  });
});

describe("applyReceipt", () => {
  it("your own read clears your badge (e.g. read in another tab)", () => {
    const chat = makeChat({ unreadCount: 4 });
    const [after] = applyReceipt([chat], { chatId: "c-1", userId: me._id, at: T(3) }, "read", me._id)!;
    expect(after.unreadCount).toBe(0);
  });

  it("moves marks forward only", () => {
    const chat = makeChat({
      readStates: [{ user: grace._id, lastReadAt: T(5), lastDeliveredAt: T(5) }],
    });
    const stale = { chatId: "c-1", userId: grace._id, at: T(2) };
    expect(applyReceipt([chat], stale, "read", me._id)![0]).toBe(chat);

    const delivered = { chatId: "c-1", userId: grace._id, at: T(9) };
    expect(applyReceipt([chat], delivered, "delivered", me._id)![0].readStates).toEqual([
      { user: grace._id, lastReadAt: T(5), lastDeliveredAt: T(9) },
    ]);
  });
});

describe("upsertChat", () => {
  it("keeps our unread count and newer preview when a broadcast copy arrives", () => {
    const ours = makeChat({ unreadCount: 2, lastMessage: makeMessage({ createdAt: T(9) }) });
    const broadcast = makeChat({ name: "Renamed", unreadCount: undefined, lastMessage: null });

    const [merged] = upsertChat([ours], broadcast);
    expect(merged).toMatchObject({ name: "Renamed", unreadCount: 2 });
    expect(merged.lastMessage?.createdAt).toBe(T(9));
  });

  it("adds new chats in activity order", () => {
    const a = makeChat({ _id: "a", createdAt: T(1) });
    const b = makeChat({ _id: "b", createdAt: T(2) });
    expect(upsertChat([a], b).map((c) => c._id)).toEqual(["b", "a"]);
  });
});

describe("message pages", () => {
  it("flattens newest-first pages into an oldest-first list", () => {
    const [m1, m2, m3] = [makeMessage(), makeMessage(), makeMessage()];
    expect(flattenPages(pages([m3, m2], [m1])).map((m) => m._id)).toEqual([m1._id, m2._id, m3._id]);
  });

  it("adds new messages to the newest page and replaces known ones", () => {
    const old = makeMessage({ createdAt: T(1) });
    const data = pages([old]);
    const incoming = makeMessage({ createdAt: T(2) });

    const added = addMessage(data, incoming)!;
    expect(added.pages[0].messages.map((m) => m._id)).toEqual([incoming._id, old._id]);

    const edited = addMessage(added, { ...incoming, content: "edited" })!;
    expect(flattenPages(edited)).toHaveLength(2);
    expect(flattenPages(edited)[1].content).toBe("edited");
  });

  it("leaves conversations that were never loaded alone", () => {
    expect(addMessage(undefined, makeMessage())).toBeUndefined();
  });

  it("tombstones deleted messages and quoted replies to them", () => {
    const parent = makeMessage({ content: "secret" });
    const reply = makeMessage({
      replyTo: { _id: parent._id, content: "secret", type: "text", isDeleted: false, sender: grace },
    });
    const [rParent, rReply] = flattenPages(markDeleted(pages([reply, parent]), parent._id));
    expect(rParent).toMatchObject({ isDeleted: true, content: "" });
    expect(rReply.replyTo).toMatchObject({ isDeleted: true, content: "" });
  });

  it("turns the chat preview into a tombstone only if it was the deleted message", () => {
    const last = makeMessage({ content: "bye" });
    const chat = makeChat({ lastMessage: last });
    expect(applyDeletedPreview([chat], "c-1", "other")![0].lastMessage?.isDeleted).toBe(false);
    expect(applyDeletedPreview([chat], "c-1", last._id)![0].lastMessage).toMatchObject({
      isDeleted: true,
      content: "",
    });
  });
});
