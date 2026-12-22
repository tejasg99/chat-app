import { describe, it, expect } from "vitest";
import { canDeleteForEveryone } from "./deleting";
import {
  clearBefore,
  expiredIn,
  markDeleted,
  removeMessages,
  type MessagePages,
} from "./chatCache";
import { grace, makeChat, makeMessage, me } from "@/test/fixtures/messages";
import type { IMessage } from "@/types";

const T = (minute: number) =>
  `2026-01-01T10:${String(minute).padStart(2, "0")}:00.000Z`;
const pages = (...messages: IMessage[]): MessagePages => ({
  pageParams: [undefined],
  pages: [
    { messages, nextCursor: null, hasMore: false, total: messages.length },
  ],
});
const ids = (data: MessagePages | undefined) =>
  data!.pages[0].messages.map((m) => m._id);

const mine = makeMessage({
  _id: "m-mine",
  sender: { _id: me._id, name: me.name },
});
const theirs = makeMessage({ _id: "m-theirs" });

describe("canDeleteForEveryone (M14)", () => {
  it("lets you delete your own messages for everyone, not someone else's", () => {
    const dm = makeChat();
    expect(canDeleteForEveryone([mine], dm, me._id)).toBe(true);
    expect(canDeleteForEveryone([mine, theirs], dm, me._id)).toBe(false);
    expect(canDeleteForEveryone([], dm, me._id)).toBe(false);
  });

  it("lets a group admin remove anyone's message", () => {
    const group = makeChat({ type: "group", admins: [me._id] });
    expect(canDeleteForEveryone([mine, theirs], group, me._id)).toBe(true);
    expect(
      canDeleteForEveryone(
        [theirs],
        makeChat({ type: "group", admins: [grace._id] }),
        me._id,
      ),
    ).toBe(false);
  });

  it("never offers it for system notices or messages already deleted", () => {
    const group = makeChat({ type: "group", admins: [me._id] });
    expect(
      canDeleteForEveryone([makeMessage({ type: "system" })], group, me._id),
    ).toBe(false);
    expect(
      canDeleteForEveryone([{ ...mine, isDeleted: true }], group, me._id),
    ).toBe(false);
  });
});

describe("chat cache for deleting (M14)", () => {
  it("marks a message removed by an admin and drops its edit mark", () => {
    const data = markDeleted(
      pages({ ...theirs, editedAt: T(1), content: "hi" }),
      theirs._id,
      true,
    );
    const [m] = data!.pages[0].messages;
    expect(m).toMatchObject({
      isDeleted: true,
      content: "",
      removedByAdmin: true,
      editedAt: null,
    });
  });

  it("removes hidden messages and turns quotes of them into deleted quotes", () => {
    const reply = makeMessage({
      _id: "m-reply",
      replyTo: {
        _id: theirs._id,
        content: "secret",
        type: "text",
        sender: grace,
        isDeleted: false,
      },
    });
    const data = removeMessages(pages(theirs, reply), [theirs._id]);
    expect(ids(data)).toEqual(["m-reply"]);
    expect(data!.pages[0].messages[0].replyTo).toMatchObject({
      isDeleted: true,
      content: "",
    });

    // Expired messages take their quotes with them
    expect(
      removeMessages(pages(theirs, reply), [theirs._id], "drop")!.pages[0]
        .messages[0].replyTo,
    ).toBeNull();
  });

  it("clears everything before the moment you cleared the chat", () => {
    const data = clearBefore(
      pages(
        makeMessage({ _id: "a", createdAt: T(1) }),
        makeMessage({ _id: "b", createdAt: T(5) }),
      ),
      T(3),
    );
    expect(ids(data)).toEqual(["b"]);
  });

  it("finds messages whose timer ran out", () => {
    const data = pages(
      makeMessage({ _id: "gone", expiresAt: T(2) }),
      makeMessage({ _id: "later", expiresAt: T(9) }),
      makeMessage({ _id: "forever" }),
    );
    expect(expiredIn(data, Date.parse(T(5)))).toEqual(["gone"]);
    expect(expiredIn(undefined)).toEqual([]);
  });
});
