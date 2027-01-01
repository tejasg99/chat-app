import {
  ModerationLog,
  type ModerationAction,
  type ModerationTarget,
} from "../models/moderationLog.model.ts";
import type { IUser } from "../types/index.ts";

/** One line on the moderation page */
export interface ModerationLogDTO {
  _id: string;
  action: ModerationAction;
  actor: { _id: string; name: string };
  targetType: ModerationTarget;
  targetId: string;
  targetLabel: string;
  reason: string;
  detail?: string;
  createdAt: string;
}

/** Adds an entry. Moderation actions call this before they answer, so none goes unrecorded. */
export const recordModeration = async (entry: {
  actor: IUser;
  action: ModerationAction;
  targetType: ModerationTarget;
  targetId: string;
  targetLabel: string;
  reason?: string;
  detail?: string;
}): Promise<void> => {
  await ModerationLog.create({
    actor: entry.actor._id,
    actorName: entry.actor.name,
    action: entry.action,
    targetType: entry.targetType,
    targetId: entry.targetId,
    targetLabel: entry.targetLabel,
    reason: entry.reason ?? "",
    detail: entry.detail,
  });
};

export const listModerationLog = async (
  page = 1,
  limit = 50,
): Promise<{ entries: ModerationLogDTO[]; total: number; totalPages: number }> => {
  const [rows, total] = await Promise.all([
    ModerationLog.find()
      .sort({ createdAt: -1, _id: -1 })
      .skip((page - 1) * limit)
      .limit(limit)
      .lean()
      .exec(),
    ModerationLog.countDocuments().exec(),
  ]);
  return {
    entries: rows.map((r) => ({
      _id: String(r._id),
      action: r.action,
      actor: { _id: String(r.actor), name: r.actorName },
      targetType: r.targetType,
      targetId: String(r.targetId),
      targetLabel: r.targetLabel,
      reason: r.reason,
      ...(r.detail && { detail: r.detail }),
      createdAt: r.createdAt.toISOString(),
    })),
    total,
    totalPages: Math.ceil(total / limit),
  };
};
