import { describe, it, expect } from "vitest";
import { Types } from "mongoose";
import { toChatDTO, toMessageDTO, toPublicUser, toSelfUser } from "../../utils/serializers.ts";

const oid = () => new Types.ObjectId();

const userDoc = () => ({
  _id: oid(),
  name: "Ada",
  email: "ada@example.com",
  avatar: "https://res.cloudinary.com/x/a.png",
  role: "user",
  isOnline: true,
  lastSeen: new Date("2026-01-01T00:00:00Z"),
  googleId: "google-123",
  password: "$2b$12$hash",
  refreshToken: "secret-refresh",
  isBlocked: false,
  blockedUsers: [oid()],
  createdAt: new Date("2025-01-01T00:00:00Z"),
  updatedAt: new Date("2025-06-01T00:00:00Z"),
});

describe("toSelfUser", () => {
  it("uses _id as a string and never exposes secrets", () => {
    const doc = userDoc();
    const dto = toSelfUser(doc);

    expect(dto._id).toBe(doc._id.toString());
    expect(dto.email).toBe("ada@example.com");
    expect(dto.blockedUsers).toEqual([doc.blockedUsers[0].toString()]);
    expect(dto.lastSeen).toBe("2026-01-01T00:00:00.000Z");
    for (const secret of ["password", "refreshToken", "googleId", "isBlocked", "id"]) {
      expect(dto).not.toHaveProperty(secret);
    }
  });
});

describe("toPublicUser", () => {
  it("omits email, role and block lists, and presence unless asked for", () => {
    const doc = userDoc();
    expect(toPublicUser(doc, { hideAvatar: true })).toEqual({
      _id: doc._id.toString(),
      name: "Ada",
      avatar: "",
    });
    expect(toPublicUser(doc, { presence: true })).toEqual({
      _id: doc._id.toString(),
      name: "Ada",
      avatar: doc.avatar,
      isOnline: true,
      lastSeen: "2026-01-01T00:00:00.000Z",
    });
    expect(toPublicUser(doc, { includeEmail: true }).email).toBe("ada@example.com");
  });
});

describe("toMessageDTO", () => {
  const view = { viewerId: "reader" };
  const sender = { _id: oid(), name: "Ada", avatar: "" };

  it("flattens a populated reply including its sender's name", () => {
    const parentSender = { _id: oid(), name: "Grace" };
    const dto = toMessageDTO(
      {
        _id: oid(),
        chat: oid(),
        sender,
        content: "yes",
        type: "text",
        replyTo: {
          _id: oid(),
          content: "lunch?",
          type: "text",
          isDeleted: false,
          sender: parentSender,
        },
        reactions: [{ emoji: "👍", reactedBy: [sender._id] }],
        readBy: [sender._id],
        isDeleted: false,
        clientId: "c_abcdef12",
        createdAt: new Date(),
      },
      view,
    );

    expect(dto.replyTo).toMatchObject({
      content: "lunch?",
      sender: { _id: parentSender._id.toString(), name: "Grace" },
    });
    expect(dto.reactions).toEqual([{ emoji: "👍", reactedBy: [sender._id.toString()] }]);
    expect(dto.clientId).toBe("c_abcdef12");
    expect(dto).not.toHaveProperty("readBy");
  });

  it("clears the content of deleted messages and deleted reply targets", () => {
    const dto = toMessageDTO(
      {
        _id: oid(),
        chat: oid(),
        sender,
        content: "This message was deleted", // legacy tombstone text
        type: "image",
        image: { width: 10, height: 10 },
        replyTo: { _id: oid(), content: "secret", type: "text", isDeleted: true, sender },
        reactions: [{ emoji: "👍", reactedBy: [sender._id] }],
        readBy: [],
        isDeleted: true,
      },
      view,
    );

    expect(dto.content).toBe("");
    expect(dto.image).toBeNull();
    expect(dto.reactions).toEqual([]);
    expect(dto.replyTo?.content).toBe("");
    expect(dto.replyTo?.isDeleted).toBe(true);
  });

  it("leaves out photos in a request, and quotes from before the reader joined", () => {
    const raw = {
      _id: oid(),
      chat: oid(),
      sender,
      content: "Photo",
      type: "image",
      replyTo: {
        _id: oid(),
        content: "old secret",
        type: "text",
        sender,
        createdAt: new Date("2026-01-01T00:00:00Z"),
      },
    };
    const dto = toMessageDTO(raw, {
      viewerId: "reader",
      withholdPhotos: true,
      historyFrom: new Date("2026-02-01T00:00:00Z"),
    });
    expect(dto.content).toBe("");
    expect(dto.replyTo).toMatchObject({ content: "", hidden: true, sender: { name: "" } });
  });

  it("includes image dimensions for image messages", () => {
    const dto = toMessageDTO(
      {
        _id: oid(),
        chat: oid(),
        sender,
        content: "https://res.cloudinary.com/x/i.png",
        type: "image",
        image: { width: 800, height: 600, publicId: "chat-app/messages/i" },
        readBy: [],
        isDeleted: false,
      },
      view,
    );
    // A link of the reader's own, and nothing about where the file is
    expect(dto.content).toMatch(/^\/api\/photos\/[a-f0-9]{24}\?v=reader&/);
    expect(JSON.stringify(dto)).not.toMatch(/cloudinary|chat-app/);
    expect(dto.image).toEqual({ width: 800, height: 600 });
    expect(dto.replyTo).toBeNull();
  });
});

describe("toChatDTO", () => {
  it("serializes members as public users and the last message as a DTO", () => {
    const member = userDoc();
    const chatId = oid();
    const dto = toChatDTO(
      {
        _id: chatId,
        type: "direct",
        members: [member],
        admins: [],
        lastMessage: {
          _id: oid(),
          chat: chatId,
          sender: { _id: member._id, name: "Ada" },
          content: "hi",
          type: "text",
          readBy: [],
          isDeleted: false,
        },
        createdBy: member._id,
        isActive: true,
      },
      { viewerId: member._id.toString() },
    );

    expect(dto.members[0]).not.toHaveProperty("email");
    expect(dto.members[0]._id).toBe(member._id.toString());
    expect(dto.lastMessage?.content).toBe("hi");
    expect(dto.createdBy).toBe(member._id.toString());
  });

  it("keeps read states of current members only, and the unread count when given", () => {
    const [ada, grace] = [userDoc(), userDoc()];
    const chatId = oid();
    const at = new Date("2026-01-01T00:00:00Z");
    const dto = toChatDTO(
      { _id: chatId, type: "direct", members: [ada, grace], admins: [], createdBy: ada._id },
      {
        readStates: [
          { chat: chatId, user: ada._id, lastReadAt: at, lastDeliveredAt: at },
          { chat: chatId, user: grace._id, lastReadAt: null, lastDeliveredAt: at },
          { chat: chatId, user: oid(), lastReadAt: at, lastDeliveredAt: at }, // ex-member
          { chat: oid(), user: ada._id, lastReadAt: at, lastDeliveredAt: at }, // other chat
        ],
        unreadCount: 3,
        viewerId: ada._id.toString(),
      },
    );

    expect(dto.readStates).toEqual([
      { user: ada._id.toString(), lastReadAt: at.toISOString(), lastDeliveredAt: at.toISOString() },
      { user: grace._id.toString(), lastReadAt: null, lastDeliveredAt: at.toISOString() },
    ]);
    expect(dto.unreadCount).toBe(3);
    expect(toChatDTO({ _id: chatId, members: [] }, { viewerId: "x" })).not.toHaveProperty(
      "unreadCount",
    );
  });
});
