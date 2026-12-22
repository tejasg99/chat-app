import { describe, it, expect, beforeEach, vi } from "vitest";
import {
  applyEdited,
  applyEditedPreview,
  applyNewMessage,
  upsertChat,
  type MessagePages,
} from "./chatCache";
import { describeSystem, listNames, systemText } from "./systemMessage";
import { dayLabel, isNewDay } from "./dates";
import { imageFileError } from "./messaging";
import { DRAFT_MAX_AGE_MS, useDraftStore } from "@/stores/draftStore";
import { blockStateFor } from "@/components/chat/ChatWindow";
import { describeDevice } from "@/components/settings/SecuritySection";
import { validatePasswordChange } from "@/components/settings/ChangePasswordForm";
import { grace, makeChat, makeMessage, me } from "@/test/fixtures/messages";
import type { ISystemInfo } from "@/types";

const pages = (
  ...messages: ReturnType<typeof makeMessage>[]
): MessagePages => ({
  pageParams: [undefined],
  pages: [{ messages, nextCursor: null, hasMore: false, total: 0 }],
});

describe("editing in the cache", () => {
  it("updates the message and quotes of it", () => {
    const original = makeMessage({ _id: "m-a", content: "teh" });
    const reply = makeMessage({
      _id: "m-b",
      replyTo: {
        _id: "m-a",
        content: "teh",
        type: "text",
        isDeleted: false,
        sender: grace,
      },
    });
    const edited = {
      ...original,
      content: "the",
      editedAt: "2026-01-01T10:05:00.000Z",
    };

    const data = applyEdited(pages(reply, original), edited)!;
    const [r, o] = data.pages[0].messages;
    expect(o).toMatchObject({ content: "the", editedAt: edited.editedAt });
    expect(r.replyTo?.content).toBe("the");
  });

  it("updates the chat preview only if it's the edited message", () => {
    const last = makeMessage({ _id: "m-last", chat: "c-1", content: "old" });
    const list = [makeChat({ lastMessage: last })];
    const edited = {
      ...last,
      content: "new",
      editedAt: "2026-01-01T10:05:00.000Z",
    };
    expect(applyEditedPreview(list, edited)![0].lastMessage?.content).toBe(
      "new",
    );
    expect(
      applyEditedPreview(list, { ...edited, _id: "m-other" })![0].lastMessage
        ?.content,
    ).toBe("old");
  });
});

describe("system messages", () => {
  it("never count as unread", () => {
    const chat = makeChat({
      lastMessage: makeMessage({ createdAt: "2026-01-01T09:00:00.000Z" }),
    });
    const notice = makeMessage({
      type: "system",
      createdAt: "2026-01-01T11:00:00.000Z",
    });
    const list = applyNewMessage([chat], notice, {
      currentUserId: me._id,
      viewing: false,
    })!;
    expect(list[0].unreadCount).toBe(0);
    expect(list[0].lastMessage?._id).toBe(notice._id);
  });

  const info = (overrides: Partial<ISystemInfo>): ISystemInfo => ({
    event: "member_added",
    actor: { _id: grace._id, name: grace.name },
    targets: [],
    value: null,
    ...overrides,
  });

  it("are worded for the reader", () => {
    expect(
      describeSystem(
        info({ targets: [{ _id: me._id, name: me.name }] }),
        me._id,
      ),
    ).toBe("Grace Hopper added you");
    expect(
      describeSystem(
        info({
          actor: { _id: me._id, name: me.name },
          targets: [{ _id: "x", name: "Linus" }],
        }),
        me._id,
      ),
    ).toBe("You added Linus");
    expect(
      describeSystem(
        info({ event: "group_renamed", value: "Book club" }),
        me._id,
      ),
    ).toBe('Grace Hopper renamed the group to "Book club"');
    expect(
      describeSystem(
        info({
          event: "admin_assigned",
          actor: { _id: me._id, name: me.name },
        }),
        me._id,
      ),
    ).toBe("You're now an admin");
    expect(
      describeSystem(
        info({
          event: "admin_demoted",
          targets: [{ _id: grace._id, name: grace.name }],
        }),
        me._id,
      ),
    ).toBe("Grace Hopper is no longer an admin");
  });

  it("fall back to the server text without details", () => {
    expect(
      systemText(
        makeMessage({ type: "system", content: "Plain text" }),
        me._id,
      ),
    ).toBe("Plain text");
  });

  it("list names naturally", () => {
    expect(listNames(["A"])).toBe("A");
    expect(listNames(["A", "B"])).toBe("A and B");
    expect(listNames(["A", "B", "C"])).toBe("A, B and C");
  });
});

describe("upsertChat", () => {
  it("keeps blockedByOther when a broadcast copy lacks it", () => {
    const list = [makeChat({ blockedByOther: true })];
    const broadcast = makeChat({ name: "x" });
    delete broadcast.blockedByOther;
    expect(upsertChat(list, broadcast)[0].blockedByOther).toBe(true);
    expect(
      upsertChat(list, makeChat({ blockedByOther: false }))[0].blockedByOther,
    ).toBe(false);
  });
});

describe("day separators", () => {
  const now = new Date(2026, 5, 10, 15, 0);
  it("labels recent days by name", () => {
    expect(dayLabel(new Date(2026, 5, 10, 8, 0), now)).toBe("Today");
    expect(dayLabel(new Date(2026, 5, 9, 23, 0), now)).toBe("Yesterday");
    expect(dayLabel(new Date(2026, 5, 6, 12, 0), now)).toBe("Saturday");
    expect(dayLabel(new Date(2026, 0, 2, 12, 0), now)).toBe("January 2");
    expect(dayLabel(new Date(2025, 11, 31, 12, 0), now)).toBe(
      "December 31, 2025",
    );
  });

  it("starts a new day across midnight", () => {
    const a = new Date(2026, 5, 9, 23, 59).toISOString();
    const b = new Date(2026, 5, 10, 0, 1).toISOString();
    expect(isNewDay(b, a)).toBe(true);
    expect(isNewDay(a, a)).toBe(false);
    expect(isNewDay(a, undefined)).toBe(true);
  });
});

describe("drafts", () => {
  beforeEach(() => useDraftStore.getState().clearAll());

  it("are kept per chat, and blank ones are dropped", () => {
    const { setDraft } = useDraftStore.getState();
    setDraft("c-1", "half a thought");
    setDraft("c-2", "other");
    setDraft("c-2", "   ");
    const { drafts, getDraft } = useDraftStore.getState();
    expect(Object.keys(drafts)).toEqual(["c-1"]);
    expect([getDraft("c-1"), getDraft("c-2")]).toEqual(["half a thought", ""]);
    expect(
      JSON.parse(localStorage.getItem("chat2vent-drafts")!).state.drafts["c-1"].text,
    ).toBe("half a thought");
  });

  it("are gone after 7 days, from the disk too (S34)", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      useDraftStore.getState().setDraft("c-1", "old");
      vi.setSystemTime(Date.now() + DRAFT_MAX_AGE_MS - 1000);
      expect(useDraftStore.getState().getDraft("c-1")).toBe("old");
      useDraftStore.getState().setDraft("c-2", "newer");
      vi.setSystemTime(Date.now() + 1000);
      expect(useDraftStore.getState().getDraft("c-1")).toBe("");
      // What a page load does
      await useDraftStore.persist.rehydrate();
      expect(localStorage.getItem("chat2vent-drafts")).not.toContain("old");
      expect(useDraftStore.getState().getDraft("c-2")).toBe("newer");
    } finally {
      vi.useRealTimers();
    }
  });

  it("from before drafts had an age are kept, starting now", async () => {
    localStorage.setItem(
      "chat2vent-drafts",
      JSON.stringify({ state: { drafts: { "c-9": "from the old version" } }, version: 0 }),
    );
    await useDraftStore.persist.rehydrate();
    expect(useDraftStore.getState().getDraft("c-9")).toBe("from the old version");
  });
});

describe("blockStateFor", () => {
  const chat = makeChat();
  it("explains why a direct chat is read-only", () => {
    expect(blockStateFor(chat, me._id, [])).toBeNull();
    expect(blockStateFor(chat, me._id, [grace._id])).toEqual({
      kind: "byMe",
      userId: grace._id,
      name: grace.name,
    });
    expect(
      blockStateFor({ ...chat, blockedByOther: true }, me._id, []),
    ).toEqual({ kind: "byThem" });
    const sent = (left: number) => ({
      ...chat,
      request: "outgoing" as const,
      requestMessagesLeft: left,
    });
    expect(blockStateFor(sent(1), me._id, [])).toBeNull();
    expect(blockStateFor(sent(0), me._id, [])).toEqual({ kind: "waiting", name: grace.name });
    const gone = makeChat({
      members: [me, { ...grace, isOnline: false, lastSeen: "", deleted: true }],
    });
    expect(blockStateFor(gone, me._id, [])).toEqual({ kind: "gone" });
    expect(
      blockStateFor(makeChat({ type: "group" }), me._id, [grace._id]),
    ).toBeNull();
  });
});

describe("small helpers", () => {
  it("validate image files", () => {
    expect(
      imageFileError(new File(["x"], "a.txt", { type: "text/plain" })),
    ).toMatch(/image/);
    expect(
      imageFileError(new File(["x"], "a.png", { type: "image/png" })),
    ).toBeNull();
  });

  it("name devices from user agents", () => {
    expect(
      describeDevice(
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/130.0 Safari/537.36",
        "web",
      ),
    ).toBe("Chrome on Windows");
    expect(describeDevice("", "mobile")).toBe("Mobile app");
  });

  it("check a password change", () => {
    expect(
      validatePasswordChange({ current: "", next: "abc", confirm: "x" }),
    ).toEqual({
      current: "Enter your current password",
      next: "Use at least 10 characters",
      confirm: "Passwords don't match",
    });
    expect(
      validatePasswordChange({
        current: "secret1-long",
        next: "secret1-long",
        confirm: "secret1-long",
      }),
    ).toEqual({ next: "Choose a different password" });
    expect(
      validatePasswordChange({
        current: "old123",
        next: "new456-long",
        confirm: "new456-long",
      }),
    ).toEqual({});
    // 72 bytes is the most bcrypt reads: 20 emoji are 40 characters but 80 bytes
    expect(
      validatePasswordChange({ current: "old123", next: "🔑".repeat(20), confirm: "🔑".repeat(20) }),
    ).toEqual({ next: "That's too long. Use a shorter password" });
  });
});
