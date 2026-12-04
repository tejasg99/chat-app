import { describe, it, expect, beforeEach } from "vitest";
import { useAuthStore } from "./authStore";
import { useMessageStore } from "./messageStore";
import { useChatStore } from "./chatStore";
import { me, makeMessage } from "@/test/fixtures/messages";
import type { IChat } from "@/types";

describe("authStore.updateUser (B3)", () => {
  beforeEach(() => useAuthStore.setState({ user: me }));

  it("merges a partial update instead of replacing the user", () => {
    useAuthStore.getState().updateUser({ avatar: "https://res.cloudinary.com/x/new.png" });
    const user = useAuthStore.getState().user!;
    expect(user.avatar).toBe("https://res.cloudinary.com/x/new.png");
    expect(user._id).toBe(me._id);
    expect(user.name).toBe(me.name);
  });

  it("does nothing when signed out", () => {
    useAuthStore.setState({ user: null });
    useAuthStore.getState().updateUser({ name: "x" });
    expect(useAuthStore.getState().user).toBeNull();
  });
});

describe("messageStore", () => {
  beforeEach(() => useMessageStore.setState({ messages: {} }));

  it("markRead adds the reader to exactly the given messages (B4)", () => {
    const [a, b] = [makeMessage(), makeMessage()];
    useMessageStore.getState().setMessages("c-1", [a, b]);
    useMessageStore.getState().markRead("c-1", [a._id], "u-reader");
    useMessageStore.getState().markRead("c-1", [a._id], "u-reader"); // idempotent

    const [ra, rb] = useMessageStore.getState().messages["c-1"];
    expect(ra.readBy).toEqual(["u-reader"]);
    expect(rb.readBy).toEqual([]);
  });

  it("markAllRead skips your own messages", () => {
    const theirs = makeMessage();
    const mine = makeMessage({ sender: { _id: me._id, name: me.name } });
    useMessageStore.getState().setMessages("c-1", [theirs, mine]);
    useMessageStore.getState().markAllRead("c-1", me._id);

    const [rTheirs, rMine] = useMessageStore.getState().messages["c-1"];
    expect(rTheirs.readBy).toEqual([me._id]);
    expect(rMine.readBy).toEqual([]);
  });

  it("deleteMessage tombstones the message and blanks replies to it (B12)", () => {
    const parent = makeMessage({ content: "secret" });
    const reply = makeMessage({
      replyTo: {
        _id: parent._id,
        content: "secret",
        type: "text",
        isDeleted: false,
        sender: { _id: "u-grace", name: "Grace" },
      },
    });
    useMessageStore.getState().setMessages("c-1", [parent, reply]);
    useMessageStore.getState().deleteMessage("c-1", parent._id);

    const [rParent, rReply] = useMessageStore.getState().messages["c-1"];
    expect(rParent).toMatchObject({ isDeleted: true, content: "" });
    expect(rReply.replyTo).toMatchObject({ isDeleted: true, content: "" });
  });
});

describe("chatStore.markLastMessageDeleted (B12)", () => {
  it("turns the preview into a tombstone only if it was the deleted message", () => {
    const last = makeMessage({ content: "bye" });
    const chat = { _id: "c-1", lastMessage: last } as IChat;
    useChatStore.setState({ chats: [chat], activeChat: chat });

    useChatStore.getState().markLastMessageDeleted("c-1", "some-other-id");
    expect(useChatStore.getState().chats[0].lastMessage?.isDeleted).toBe(false);

    useChatStore.getState().markLastMessageDeleted("c-1", last._id);
    expect(useChatStore.getState().chats[0].lastMessage).toMatchObject({
      isDeleted: true,
      content: "",
    });
    expect(useChatStore.getState().activeChat?.lastMessage?.isDeleted).toBe(true);
  });
});
