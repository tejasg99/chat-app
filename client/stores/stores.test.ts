import { describe, it, expect, beforeEach } from "vitest";
import { useAuthStore } from "./authStore";
import { useOutboxStore } from "./outboxStore";
import { usePresenceStore } from "./presenceStore";
import { me } from "@/test/fixtures/messages";
import type { IOutgoingMessage } from "@/types";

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

const outgoing = (overrides: Partial<IOutgoingMessage> = {}): IOutgoingMessage => ({
  clientId: "c_one",
  chatId: "c-1",
  type: "text",
  content: "hi",
  replyTo: null,
  createdAt: "2026-01-01T10:00:00.000Z",
  status: "sending",
  ...overrides,
});

describe("outboxStore", () => {
  beforeEach(() => useOutboxStore.setState({ byChat: {} }));

  it("keeps pending messages per chat and updates them by clientId", () => {
    const outbox = useOutboxStore.getState();
    outbox.add(outgoing());
    outbox.add(outgoing({ clientId: "c_two", chatId: "c-2" }));
    outbox.update("c_one", { status: "failed", error: "No connection" });

    expect(useOutboxStore.getState().byChat["c-1"]).toEqual([
      expect.objectContaining({ clientId: "c_one", status: "failed" }),
    ]);
    expect(useOutboxStore.getState().find("c_two")?.chatId).toBe("c-2");
  });

  it("frees an image preview when its entry is removed", () => {
    const revoked: string[] = [];
    URL.revokeObjectURL = (url: string) => void revoked.push(url);
    useOutboxStore.getState().add(outgoing({ type: "image", previewUrl: "blob:x" }));

    useOutboxStore.getState().remove("c_one");
    expect(useOutboxStore.getState().all()).toEqual([]);
    expect(revoked).toEqual(["blob:x"]);
  });
});

describe("presenceStore", () => {
  beforeEach(() => usePresenceStore.getState().reset());

  it("a snapshot replaces the online set; offline records lastSeen", () => {
    const presence = usePresenceStore.getState();
    presence.setOnline("u-stale");
    presence.setInitialPresence(["u-a", "u-b"]);
    presence.setOffline("u-b", "2026-01-01T12:00:00.000Z");

    const state = usePresenceStore.getState();
    expect([...state.onlineUsers]).toEqual(["u-a"]);
    expect(state.lastSeen["u-b"]).toBe("2026-01-01T12:00:00.000Z");
  });

  it("tracks typing per chat without duplicates", () => {
    const presence = usePresenceStore.getState();
    presence.addTyping("c-1", "u-a", "Ada");
    presence.addTyping("c-1", "u-a", "Ada");
    presence.addTyping("c-2", "u-b", "Bob");
    presence.removeTyping("c-1", "u-a");

    const typing = usePresenceStore.getState().typingUsers;
    expect(typing["c-1"]).toEqual([]);
    expect(typing["c-2"]).toEqual([{ userId: "u-b", name: "Bob" }]);
  });
});
