import { Types } from "mongoose";
import { ApiError } from "../utils/ApiError.ts";
import { Chat } from "../models/chat.model.ts";
import { Message } from "../models/message.model.ts";
import { Report } from "../models/report.model.ts";
import { findUserById } from "../repositories/auth.repository.ts";
import { userHasPassword } from "../repositories/user.repository.ts";
import { photoUrl } from "../utils/photoUrl.ts";
import { toSelfUser } from "../utils/serializers.ts";
import { notExpired } from "../utils/timer.ts";
import { readableContent } from "../utils/messageBox.ts";
import { listSessions } from "./session.service.ts";
import { loadAudiences, viewOf } from "./audience.service.ts";
import { isVisibleTo } from "../utils/serializers.ts";
import { enqueuePhotoDeletion, queuePhotoDeletion } from "./photoDeletion.service.ts";
import { toChat } from "../sockets/realtime.ts";
import type { EncryptedBody, IMessage, StoredPhoto } from "../types/index.ts";

/*
 * Your data (S37). An export of what the account holds about its owner, and taking
 * back everything they sent when they delete the account.
 */

export interface DataExport {
  exportedAt: string;
  /** Photo links work for a short while (15 to 30 minutes), and only while you can see the message */
  note: string;
  account: ReturnType<typeof toSelfUser>;
  sessions: Awaited<ReturnType<typeof listSessions>>;
  chats: {
    _id: string;
    type: string;
    name?: string;
    members: string[];
    disappearAfter: number;
  }[];
  messages: {
    _id: string;
    chat: string;
    type: string;
    text?: string;
    photo?: string;
    /**
     * Only your devices can open these, so the app decrypts them before it saves the file.
     * `file` is a link to the encrypted photo, if there is one.
     */
    encrypted?: EncryptedBody & { clientId: string; file: string | null };
    replyTo: string | null;
    sentAt: string;
    editedAt: string | null;
    expiresAt: string | null;
  }[];
  reports: {
    targetType: string;
    reason: string;
    description: string;
    status: string;
    createdAt: string;
  }[];
}

const iso = (d: Date | null | undefined): string | null => (d ? new Date(d).toISOString() : null);

/** Everything the account holds that is its owner's: profile, sessions, chats, what they sent. */
export const exportMyDataService = async (
  userId: string,
  sessionId?: string,
): Promise<DataExport> => {
  const user = await findUserById(userId);
  if (!user || user.deletedAt) throw new ApiError(404, "User not found");

  const [hasPassword, sessions, chats, sent, reports] = await Promise.all([
    userHasPassword(userId),
    listSessions(userId, sessionId),
    Chat.find({ members: userId, isActive: true })
      .select("type name members disappearAfter")
      .populate("members", "name")
      .lean<
        {
          _id: Types.ObjectId;
          type: string;
          name?: string;
          members: { _id: Types.ObjectId; name: string }[];
          disappearAfter?: number;
        }[]
      >()
      .exec(),
    Message.find({ sender: userId, isDeleted: false, type: { $ne: "system" }, ...notExpired() })
      .select(
        "chat type content sealed image encrypted clientId replyTo createdAt editedAt expiresAt hiddenFor",
      )
      .sort({ _id: 1 })
      .lean<IMessage[]>()
      .exec(),
    Report.find({ reportedBy: userId })
      .select("targetType reason description status createdAt")
      .sort({ createdAt: -1 })
      .lean<
        {
          targetType: string;
          reason: string;
          description?: string;
          status: string;
          createdAt: Date;
        }[]
      >()
      .exec(),
  ]);

  // What they deleted for themselves or cleared stays out, as it does in the app
  const audiences = new Map(
    (await loadAudiences([...new Set(sent.map((m) => m.chat.toString()))])).map((a) => [
      a.chatId,
      a,
    ]),
  );
  const visible = sent.filter((m) => {
    const audience = audiences.get(m.chat.toString());
    return !audience || isVisibleTo(m, viewOf(audience, userId));
  });

  return {
    exportedAt: new Date().toISOString(),
    note:
      "Photo links work for 15 to 30 minutes after the export, and only while you're still " +
      "in the chat. Download them now if you want to keep them.",
    account: toSelfUser(user, { hasPassword }),
    sessions,
    chats: chats.map((c) => ({
      _id: c._id.toString(),
      type: c.type,
      ...(c.name && { name: c.name }),
      members: c.members.map((m) => m.name),
      disappearAfter: c.disappearAfter ?? 0,
    })),
    messages: visible.map((m) => ({
      _id: m._id.toString(),
      chat: m.chat.toString(),
      type: m.type,
      ...(m.type === "image"
        ? {
            photo: photoUrl({ messageId: m._id.toString(), viewerId: userId, scope: "member" }),
          }
        : m.type === "encrypted" && m.encrypted
          ? {
              encrypted: {
                ciphertext: m.encrypted.ciphertext,
                commitment: m.encrypted.commitment,
                clientId: m.clientId ?? "",
                file: m.image
                  ? photoUrl({ messageId: m._id.toString(), viewerId: userId, scope: "member" })
                  : null,
              },
            }
          : { text: readableContent(m) }),
      replyTo: m.replyTo ? m.replyTo.toString() : null,
      sentAt: iso(m.createdAt)!,
      editedAt: iso(m.editedAt),
      expiresAt: iso(m.expiresAt),
    })),
    reports: reports.map((r) => ({
      targetType: r.targetType,
      reason: r.reason,
      description: r.description ?? "",
      status: r.status,
      createdAt: iso(r.createdAt)!,
    })),
  };
};

/**
 * Deletes for everyone every message the user sent, photos included, as part of
 * deleting the account. Copies kept with open reports stay until those close (S23).
 */
export const deleteAllMessagesOfService = async (userId: string): Promise<number> => {
  const sender = new Types.ObjectId(userId);
  const filter = { sender, isDeleted: false, type: { $ne: "system" as const } };
  const messages = await Message.find(filter)
    .select("_id chat image")
    .lean<{ _id: Types.ObjectId; chat: Types.ObjectId; image?: StoredPhoto }[]>()
    .exec();
  if (messages.length === 0) return 0;

  const photos = messages.map((m) => m.image);
  await enqueuePhotoDeletion(...photos);
  await Message.updateMany(filter, {
    $set: { isDeleted: true, content: "", reactions: [] },
    $unset: { image: 1, encrypted: 1, editedAt: 1, sealed: 1 },
  }).exec();
  for (const m of messages) {
    toChat(m.chat.toString()).emit("message:deleted", {
      messageId: m._id.toString(),
      chatId: m.chat.toString(),
    });
  }
  await queuePhotoDeletion(...photos);
  return messages.length;
};
