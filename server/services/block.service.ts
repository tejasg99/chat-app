import { ApiError } from "../utils/ApiError.ts";
import { contactsAmong } from "../repositories/chat.repository.ts";
import { findUserGates, type UserGate } from "../repositories/user.repository.ts";
import { allows, hasBlocked, privacyOf } from "../utils/privacy.ts";

// ─── Who may talk to whom ─────────────────────────────────────────────────────
// Blocking works both ways: if either person blocked the other, neither can
// start a direct chat or send in an existing one, and the blocker can't add
// the other to a group. Banned and deleted accounts can't be reached at all.

const isGone = (user: UserGate | undefined): boolean => !user || user.isBlocked || !!user.deletedAt;

export interface PairBlockState {
  /** `a` blocked `b` */
  aBlockedB: boolean;
  /** `b` blocked `a` */
  bBlockedA: boolean;
  /** `b` no longer exists, is banned or deleted */
  bGone: boolean;
}

export const pairBlockState = async (a: string, b: string): Promise<PairBlockState> => {
  const gates = await findUserGates([a, b]);
  const userA = gates.find((u) => u._id.toString() === a);
  const userB = gates.find((u) => u._id.toString() === b);
  return {
    aBlockedB: !!userA && hasBlocked(userA, b),
    bBlockedA: !!userB && hasBlocked(userB, a),
    bGone: isGone(userB),
  };
};

/** Throws unless `sender` may send to `other` in a direct chat they share. */
export const assertCanMessage = (
  sender: UserGate | undefined,
  other: UserGate | undefined,
): void => {
  if (!sender || !other || isGone(other))
    throw new ApiError(403, "This account is no longer available");
  if (hasBlocked(sender, other._id))
    throw new ApiError(403, "You blocked this person. Unblock them to send messages.");
  if (hasBlocked(other, sender._id))
    throw new ApiError(403, "You can't send messages to this person");
};

/**
 * Whether a first message from `senderId` lands in the chat list or in Requests.
 * Throws if the other person doesn't take messages from them at all.
 */
export const firstMessageGoesTo = async (
  senderId: string,
  otherId: string,
): Promise<"chat" | "requests"> => {
  const [gates, contacts] = await Promise.all([
    findUserGates([otherId]),
    contactsAmong(senderId, [otherId]),
  ]);
  const isContact = contacts.has(otherId);
  if (!allows(privacyOf(gates[0]).messages, isContact)) {
    throw new ApiError(403, "This person doesn't accept messages from you");
  }
  return isContact ? "chat" : "requests";
};

/**
 * Throws unless every id is a reachable account that has no block either way
 * with the person adding them. Splits them into those who can be added straight
 * away and those whose settings mean they get an invite.
 */
export const sortGroupAdditions = async (
  requesterId: string,
  ids: string[],
): Promise<{ add: string[]; invite: string[] }> => {
  if (ids.length === 0) return { add: [], invite: [] };
  const contacts = await contactsAmong(requesterId, ids);
  const gates = await findUserGates([requesterId, ...ids]);
  const byId = new Map(gates.map((u) => [u._id.toString(), u]));
  const requester = byId.get(requesterId);

  const missing = ids.filter((id) => isGone(byId.get(id)));
  if (missing.length > 0) throw new ApiError(400, "Some of these people don't exist");

  const refused = ids
    .map((id) => byId.get(id)!)
    .filter(
      (u) => hasBlocked(u, requesterId) || (requester && hasBlocked(requester, u._id.toString())),
    );
  if (refused.length > 0) {
    throw new ApiError(
      400,
      `${refused.map((u) => u.name).join(", ")} can't be added to this group`,
    );
  }

  const canAdd = (id: string) => allows(privacyOf(byId.get(id)).groups, contacts.has(id));
  return { add: ids.filter(canAdd), invite: ids.filter((id) => !canAdd(id)) };
};
