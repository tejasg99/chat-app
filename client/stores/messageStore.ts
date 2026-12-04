import { create } from "zustand";
import { IMessage } from "@/types";

interface MessageState {
  messages: Record<string, IMessage[]>;
  setMessages: (chatId: string, messages: IMessage[]) => void;
  appendMessage: (chatId: string, message: IMessage) => void;
  prependMessages: (chatId: string, messages: IMessage[]) => void;
  updateMessage: (chatId: string, updated: IMessage) => void;
  deleteMessage: (chatId: string, messageId: string) => void;
  /** Adds `userId` to readBy on the given messages */
  markRead: (chatId: string, messageIds: string[], userId: string) => void;
  /** Adds `userId` to readBy on every message in the chat sent by someone else */
  markAllRead: (chatId: string, userId: string) => void;
}

const addReader = (msg: IMessage, userId: string): IMessage =>
  msg.readBy.includes(userId) ? msg : { ...msg, readBy: [...msg.readBy, userId] };

export const useMessageStore = create<MessageState>()((set) => ({
  messages: {},

  setMessages: (chatId, messages) =>
    set((state) => ({
      messages: { ...state.messages, [chatId]: messages },
    })),

  appendMessage: (chatId, message) =>
    set((state) => ({
      messages: {
        ...state.messages,
        [chatId]: [...(state.messages[chatId] ?? []), message],
      },
    })),

  prependMessages: (chatId, messages) =>
    set((state) => ({
      messages: {
        ...state.messages,
        [chatId]: [...messages, ...(state.messages[chatId] ?? [])],
      },
    })),

  updateMessage: (chatId, updated) =>
    set((state) => ({
      messages: {
        ...state.messages,
        [chatId]: (state.messages[chatId] ?? []).map((msg) =>
          msg._id === updated._id ? updated : msg
        ),
      },
    })),

  deleteMessage: (chatId, messageId) =>
    set((state) => ({
      messages: {
        ...state.messages,
        [chatId]: (state.messages[chatId] ?? []).map((msg) => {
          if (msg._id === messageId) {
            return { ...msg, isDeleted: true, content: "", reactions: [], image: null };
          }
          // Replies to the deleted message lose its text too
          if (msg.replyTo?._id === messageId) {
            return { ...msg, replyTo: { ...msg.replyTo, isDeleted: true, content: "" } };
          }
          return msg;
        }),
      },
    })),

  markRead: (chatId, messageIds, userId) =>
    set((state) => {
      const ids = new Set(messageIds);
      return {
        messages: {
          ...state.messages,
          [chatId]: (state.messages[chatId] ?? []).map((msg) =>
            ids.has(msg._id) ? addReader(msg, userId) : msg,
          ),
        },
      };
    }),

  markAllRead: (chatId, userId) =>
    set((state) => ({
      messages: {
        ...state.messages,
        [chatId]: (state.messages[chatId] ?? []).map((msg) =>
          msg.sender._id === userId || msg.isDeleted ? msg : addReader(msg, userId),
        ),
      },
    })),
}));