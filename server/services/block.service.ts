import { ApiError } from "../utils/ApiError.ts";
import { findUserGates, type UserGate } from "../repositories/user.repository.ts";

// ─── Who may talk to whom ─────────────────────────────────────────────────────
// Blocking works both ways: if either person blocked the other, neither can
// start a direct chat or send in an existing one, and the blocker can't add
// the other to a group. Banned and deleted accounts can't be reached at all.

const hasBlocked = (user: UserGate, otherId: string): boolean =>
  (user.blockedUsers ?? []).some((id) => id.toString() === otherId);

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

/** Throws unless `senderId` may send to `otherId` in a direct chat. */
export const assertCanMessageDirectly = async (
  senderId: string,
  otherId: string,
): Promise<void> => {
  const state = await pairBlockState(senderId, otherId);
  if (state.bGone) throw new ApiError(403, "This account is no longer available");
  if (state.aBlockedB)
    throw new ApiError(403, "You blocked this person. Unblock them to send messages.");
  if (state.bBlockedA) throw new ApiError(403, "You can't send messages to this person");
};

/**
 * Throws unless every id is a reachable account that has no block either way
 * with the person adding them.
 */
export const assertCanAddToGroup = async (requesterId: string, ids: string[]): Promise<void> => {
  if (ids.length === 0) return;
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
};
