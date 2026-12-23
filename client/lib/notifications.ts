import type { IChat, IMessage } from "@/types";
import { groupFace } from "@/lib/groups";
import { systemText } from "@/lib/systemMessage";
import { useDeviceStore } from "@/stores/deviceStore";

/*
 * Browser notifications for messages in chats you aren't looking at.
 * Permission is only asked from a click (NotificationPrompt), never on load.
 */

export const notificationsSupported = (): boolean =>
  typeof window !== "undefined" && "Notification" in window;

export const notificationPermission = ():
  NotificationPermission | "unsupported" =>
  notificationsSupported() ? Notification.permission : "unsupported";

export async function requestNotificationPermission(): Promise<NotificationPermission> {
  if (!notificationsSupported()) return "denied";
  return Notification.requestPermission();
}

export function chatTitle(
  chat: IChat | undefined,
  currentUserId: string,
): string {
  if (!chat) return "New message";
  if (chat.type === "group") return groupFace(chat).name;
  return (
    chat.members.find((m) => m._id !== currentUserId)?.name ?? "Direct message"
  );
}

export function messagePreview(message: IMessage, currentUserId = ""): string {
  if (message.isDeleted) return "Message deleted";
  if (message.type === "system") return systemText(message, currentUserId);
  if (message.type === "image") return "Photo";
  if (message.type === "encrypted") return "Encrypted message";
  return message.content.length > 120
    ? `${message.content.slice(0, 117)}…`
    : message.content;
}

export function showMessageNotification(
  message: IMessage,
  chat: IChat | undefined,
  currentUserId: string,
  onOpen: () => void,
): void {
  // Group notices aren't worth an interruption
  if (notificationPermission() !== "granted" || message.type === "system")
    return;
  const title = chatTitle(chat, currentUserId);
  const body = useDeviceStore.getState().hideNotificationText
    ? "New message"
    : chat?.type === "group"
      ? `${message.sender.name}: ${messagePreview(message)}`
      : messagePreview(message);
  try {
    // One notification per chat: a newer message replaces the older one
    const notification = new Notification(title, { body, tag: message.chat });
    notification.onclick = () => {
      window.focus();
      onOpen();
      notification.close();
    };
    // A disappearing message takes its notification with it
    if (message.expiresAt) {
      const ms = Date.parse(message.expiresAt) - Date.now();
      // setTimeout can't wait longer than ~24.8 days; nobody keeps one open that long
      if (ms < 2 ** 31 - 1)
        setTimeout(() => notification.close(), Math.max(0, ms));
    }
  } catch {
    // Some browsers (Android Chrome) only allow notifications from a service worker
  }
}

const BASE_TITLE = "Chat2vent";

/** "(3) Chat2vent" while anything is unread. */
export function setUnreadTitle(total: number): void {
  if (typeof document === "undefined") return;
  document.title =
    total > 0 ? `(${total > 99 ? "99+" : total}) ${BASE_TITLE}` : BASE_TITLE;
}
