import type { IChat, IPublicUser } from "@/types";

export type ReceiptStatus = "sent" | "delivered" | "seen";

export interface Receipt {
  status: ReceiptStatus;
  /** Other members who have read the message */
  seenBy: IPublicUser[];
}

const reached = (mark: string | null | undefined, sentAt: number) =>
  !!mark && Date.parse(mark) >= sentAt;

/**
 * Where one of your messages has got to, from the members' read marks:
 *   sent       saved on the server
 *   delivered  reached a device of every other member
 *   seen       every other member has read it
 * (In a DM "every other member" is one person.) `seenBy` lists who has read
 * it so far, for "Seen by N" in groups.
 */
export function receiptFor(createdAt: string, chat: IChat, currentUserId: string): Receipt {
  const sentAt = Date.parse(createdAt);
  const others = chat.members.filter((m) => m._id !== currentUserId);
  const stateOf = (userId: string) => chat.readStates?.find((s) => s.user === userId);

  const seenBy = others.filter((m) => reached(stateOf(m._id)?.lastReadAt, sentAt));
  const deliveredCount = others.filter((m) => {
    const state = stateOf(m._id);
    return reached(state?.lastDeliveredAt, sentAt) || reached(state?.lastReadAt, sentAt);
  }).length;

  const everyone = others.length;
  const status: ReceiptStatus =
    everyone > 0 && seenBy.length === everyone
      ? "seen"
      : everyone > 0 && deliveredCount === everyone
        ? "delivered"
        : "sent";
  return { status, seenBy };
}
