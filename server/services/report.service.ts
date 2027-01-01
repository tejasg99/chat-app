import { ApiError } from "../utils/ApiError.ts";
import { isObjectId } from "../utils/objectId.ts";
import {
  createReport,
  findReportById,
  findDuplicateReport,
  findAllReports,
  updateReportStatus,
  findReportsByUser,
  findExpiredEvidence,
  dropEvidence,
} from "../repositories/report.repository.ts";
import { findMessageById, visibleTo } from "../repositories/message.repository.ts";
import { historyStartOf, loadAudience, viewOf } from "./audience.service.ts";
import { checkReveal, type Reveal } from "./franking.service.ts";
import { enqueuePhotoDeletion, queuePhotoDeletion } from "./photoDeletion.service.ts";
import { isVisibleTo } from "../utils/serializers.ts";
import { findUserById } from "../repositories/auth.repository.ts";
import { User } from "../models/user.model.ts";
import { Message } from "../models/message.model.ts";
import { photoUrl } from "../utils/photoUrl.ts";
import { recordModeration } from "./moderationLog.service.ts";
import { readableContent, sealedContent } from "../utils/messageBox.ts";
import type {
  IMessage,
  IReport,
  IReportEvidence,
  IUser,
  ReportStatus,
  ReportTargetType,
  ReportReason,
} from "../types/index.ts";

/** What the moderation page shows about one report */
export interface AdminReportDTO {
  _id: string;
  reason: ReportReason;
  description: string;
  status: ReportStatus;
  createdAt: string;
  /** No email: an admin opens it on purpose (revealReporterEmailService), which is logged (S33) */
  reportedBy: { _id: string; name: string } | null;
  targetType: ReportTargetType;
  /** Message reports: the chat it was in, to read more of it (services/adminChat.service.ts) */
  chatId: string | null;
  /** The reported user, or the sender of the reported message */
  user: { _id: string; name: string; email: string; isBanned: boolean; isDeleted: boolean } | null;
  /** Only for message reports */
  message: { _id: string; content: string; type: string; isDeleted: boolean } | null;
  /**
   * Message reports: the copy kept when it was reported, the reported message last
   * and the ones before it first. Gone 90 days after the report closes (S23).
   */
  evidence: EvidenceDTO[];
}

export interface EvidenceDTO {
  messageId: string;
  sender: { _id: string; name: string };
  type: string;
  /**
   * Text, or a link to the kept photo that works for this admin. Empty for type
   * "encrypted": a message the reporter couldn't show us.
   */
  content: string;
  /** Opens the photo when the file is encrypted (the browser does it) */
  photoKey: { info: string; mime: string } | null;
  sentAt: string;
  editedAt: string | null;
  reported: boolean;
}

const toEvidenceDTO = (e: IReportEvidence, adminId: string): EvidenceDTO => ({
  messageId: String(e.messageId),
  sender: { _id: String(e.sender?._id ?? ""), name: e.sender?.name ?? "" },
  type: e.type,
  content:
    e.type === "image"
      ? e.image
        ? photoUrl({ messageId: String(e.messageId), viewerId: adminId, scope: "report" })
        : ""
      : readableContent(e),
  photoKey: e.photoKey ? { info: e.photoKey.info, mime: e.photoKey.mime } : null,
  sentAt: new Date(e.sentAt).toISOString(),
  editedAt: e.editedAt ? new Date(e.editedAt).toISOString() : null,
  reported: !!e.reported,
});

interface LeanUser {
  _id: unknown;
  name: string;
  email: string;
  isBlocked?: boolean;
  deletedAt?: Date | null;
}

const userSummary = (u: LeanUser | undefined) =>
  u
    ? {
        _id: String(u._id),
        name: u.name,
        email: u.email,
        isBanned: !!u.isBlocked && !u.deletedAt,
        isDeleted: !!u.deletedAt,
      }
    : null;

/** Adds reporter, reported user and reported message to each report. */
const toAdminReports = async (reports: IReport[], adminId: string): Promise<AdminReportDTO[]> => {
  const messageIds = reports.filter((r) => r.targetType === "message").map((r) => r.targetId);
  const messages = await Message.find({ _id: { $in: messageIds } })
    .select("content type isDeleted sender")
    .lean<{ _id: unknown; content: string; type: string; isDeleted: boolean; sender: unknown }[]>()
    .exec();
  const messageById = new Map(messages.map((m) => [String(m._id), m]));

  const userIds = new Set<string>();
  for (const r of reports) {
    userIds.add(String((r.reportedBy as unknown as { _id?: unknown })?._id ?? r.reportedBy));
    if (r.targetType === "user") userIds.add(String(r.targetId));
  }
  for (const m of messages) userIds.add(String(m.sender));
  for (const r of reports) {
    const copy = r.evidence?.find((e) => e.reported);
    if (copy?.sender?._id) userIds.add(String(copy.sender._id));
  }
  const users = await User.find({ _id: { $in: [...userIds] } })
    .select("name email isBlocked deletedAt")
    .lean<LeanUser[]>()
    .exec();
  const userById = new Map(users.map((u) => [String(u._id), u]));

  return reports.map((r) => {
    const reporterId = String((r.reportedBy as unknown as { _id?: unknown })?._id ?? r.reportedBy);
    const reporter = userById.get(reporterId);
    const message = r.targetType === "message" ? messageById.get(String(r.targetId)) : undefined;
    const evidence = (r.evidence ?? []).map((e) => toEvidenceDTO(e, adminId));
    const copy = evidence.find((e) => e.reported);
    // The sender, from the message, or from the copy once the message is gone
    const targetUserId =
      r.targetType === "message"
        ? message
          ? String(message.sender)
          : (copy?.sender._id ?? "")
        : String(r.targetId);
    return {
      _id: String(r._id),
      reason: r.reason,
      description: r.description ?? "",
      status: r.status,
      createdAt: r.createdAt.toISOString(),
      reportedBy: reporter ? { _id: reporterId, name: reporter.name } : null,
      targetType: r.targetType,
      chatId: r.chat ? String(r.chat) : null,
      user: userSummary(userById.get(targetUserId)),
      // As it is now: deleted, or gone with its timer. What it said is in the evidence.
      message:
        r.targetType === "message"
          ? {
              _id: String(r.targetId),
              content: copy?.content ?? "",
              type: copy?.type ?? message?.type ?? "text",
              isDeleted: !message || message.isDeleted,
            }
          : null,
      evidence,
    };
  });
};

// ─── Submit a new report ──────────────────────────────────────────────────────

export const createReportService = async (input: {
  reportedBy: string;
  targetType: ReportTargetType;
  targetId: string;
  reason: ReportReason;
  description?: string;
  /** Encrypted messages: what they said, with proof (services/franking.service.ts) */
  reveal?: Reveal[];
}): Promise<IReport> => {
  const { reportedBy, targetType, targetId, reason, description, reveal = [] } = input;

  // Prevent self-reporting
  if (targetType === "user" && targetId === reportedBy) {
    throw new ApiError(400, "You cannot report yourself");
  }

  // Verify the reported target actually exists
  if (!isObjectId(targetId)) {
    throw new ApiError(
      404,
      targetType === "user" ? "Reported user not found" : "Reported message not found",
    );
  }
  if (targetType === "user") {
    const target = await findUserById(targetId);
    if (!target) throw new ApiError(404, "Reported user not found");
  }
  // Only someone in the chat who can see the message may report it, and then a copy
  // is kept, so deleting it or a timer can't take the evidence away (S23)
  const kept = targetType === "message" ? await keepEvidence(targetId, reportedBy, reveal) : null;

  // Prevent duplicate reports
  const duplicate = await findDuplicateReport(reportedBy, targetId, targetType);
  if (duplicate) {
    throw new ApiError(409, "You have already reported this content");
  }

  return createReport({
    reportedBy: reportedBy as unknown as never,
    targetType,
    targetId: targetId as unknown as never,
    reason,
    description,
    ...(kept && { chat: kept.chat as unknown as never, evidence: kept.evidence }),
  });
};

/** Messages kept from before the reported one */
const EVIDENCE_CONTEXT = 5;

const toEvidence = (m: IMessage, reported: boolean, reveal: Reveal[]): IReportEvidence => {
  const sender = m.sender as unknown as { _id: unknown; name?: string };
  const shown = reveal.find((r) => r.messageId === m._id.toString());
  const said = shown && !m.isDeleted ? checkReveal(shown, m) : null;
  if (reported && m.type === "encrypted" && !said) {
    throw new ApiError(
      400,
      "Your device can't show what this encrypted message said, so it can't be reported. Report the person instead",
      ["reveal_required"],
    );
  }
  return {
    messageId: m._id,
    sender: { _id: sender?._id ?? sender, name: sender?.name ?? "" } as IReportEvidence["sender"],
    type: said ? (said.type === "photo" ? "image" : "text") : m.type,
    // Kept sealed, like the message itself: the copy mustn't be the one readable place
    ...sealedContent(
      said?.type === "text"
        ? said.text
        : m.isDeleted || m.type === "image" || m.type === "encrypted"
          ? ""
          : readableContent(m),
    ),
    ...(!m.isDeleted &&
      (m.type === "image" || said?.type === "photo") &&
      m.image && { image: m.image }),
    ...(said?.type === "photo" && { photoKey: said.photoKey }),
    ...(m.editedAt && !m.isDeleted && { editedAt: m.editedAt }),
    sentAt: m.createdAt,
    reported,
  };
};

/**
 * The reported message and up to 5 before it, as the reporter sees them: nothing
 * they deleted for themselves, cleared or joined after. 404 for anyone who can't
 * see it, members or not, so a guessed id tells them nothing.
 */
const keepEvidence = async (
  messageId: string,
  reporterId: string,
  reveal: Reveal[],
): Promise<{ chat: unknown; evidence: IReportEvidence[] }> => {
  const notFound = () => new ApiError(404, "Reported message not found");
  const message = await findMessageById(messageId);
  if (!message) throw notFound();
  const audience = await loadAudience(message.chat.toString());
  if (!audience?.members.includes(reporterId)) throw notFound();
  if (!isVisibleTo(message, viewOf(audience, reporterId))) throw notFound();
  if (message.isDeleted) throw new ApiError(400, "This message was deleted");
  if (message.type === "system") throw new ApiError(400, "Group notices can't be reported");

  const before = await Message.find({
    chat: message.chat,
    _id: { $lt: message._id },
    ...visibleTo({ viewerId: reporterId, since: historyStartOf(audience, reporterId) }),
  })
    .sort({ _id: -1 })
    .limit(EVIDENCE_CONTEXT)
    .populate("sender", "name")
    .lean<IMessage[]>()
    .exec();
  const target = await Message.findById(message._id)
    .populate("sender", "name")
    .lean<IMessage>()
    .exec();
  if (!target) throw notFound();
  return {
    chat: message.chat,
    evidence: [
      ...before.reverse().map((m) => toEvidence(m, false, reveal)),
      toEvidence(target, true, reveal),
    ],
  };
};

// ─── Retention ────────────────────────────────────────────────────────────────
// Evidence goes 90 days after its report closed; the report itself (who, why, what
// was decided) stays. Photos the copies held go to the deletion queue, which keeps
// any a live message still uses. Returns how many reports were purged.

export const purgeExpiredEvidenceService = async (): Promise<number> => {
  const expired = await findExpiredEvidence();
  if (expired.length === 0) return 0;
  const photos = expired.flatMap((r) => (r.evidence ?? []).map((e) => e.image));
  // Written down first, so a crash after dropping the copies can't lose the files
  await enqueuePhotoDeletion(...photos);
  await dropEvidence(expired.map((r) => r._id));
  await queuePhotoDeletion(...photos);
  return expired.length;
};

// ─── Get all reports (admin only) ─────────────────────────────────────────────

export const getAllReportsService = async (
  adminId: string,
  status?: ReportStatus,
  page?: number,
  limit?: number,
): Promise<{ reports: AdminReportDTO[]; total: number; totalPages: number }> => {
  const { reports, total } = await findAllReports(status, page, limit);
  const totalPages = Math.ceil(total / (limit ?? 20));
  return { reports: await toAdminReports(reports, adminId), total, totalPages };
};

// ─── Update report status (admin only) ───────────────────────────────────────

const REASON_LABEL: Record<ReportReason, string> = {
  spam: "Spam",
  harassment: "Harassment",
  hate_speech: "Hate speech",
  inappropriate_content: "Inappropriate content",
  other: "Other",
};

const reportLabel = (report: IReport): string =>
  `${REASON_LABEL[report.reason] ?? report.reason} report on a ${report.targetType}`;

export const updateReportStatusService = async (
  reportId: string,
  status: ReportStatus,
  admin: IUser,
  note = "",
): Promise<IReport> => {
  if (!isObjectId(reportId)) throw new ApiError(404, "Report not found");
  const report = await findReportById(reportId);
  if (!report) throw new ApiError(404, "Report not found");

  if (report.status === "resolved" || report.status === "dismissed") {
    throw new ApiError(400, "This report has already been closed");
  }

  const updated = await updateReportStatus(reportId, status, admin._id.toString());
  await recordModeration({
    actor: admin,
    action: "report_status_changed",
    targetType: "report",
    targetId: reportId,
    targetLabel: reportLabel(report),
    reason: note,
    detail: `${report.status} → ${status}`,
  });
  return updated!;
};

/** The reporter's email, for an admin who needs to contact them. Every look is logged (S33). */
export const revealReporterEmailService = async (
  reportId: string,
  admin: IUser,
  reason: string,
): Promise<{ email: string }> => {
  if (!isObjectId(reportId)) throw new ApiError(404, "Report not found");
  const report = await findReportById(reportId);
  if (!report) throw new ApiError(404, "Report not found");
  const reporterId = String(
    (report.reportedBy as unknown as { _id?: unknown })?._id ?? report.reportedBy,
  );
  const reporter = await findUserById(reporterId);
  if (!reporter || reporter.deletedAt) throw new ApiError(404, "The reporter's account is gone");

  await recordModeration({
    actor: admin,
    action: "reporter_revealed",
    targetType: "report",
    targetId: reportId,
    targetLabel: reportLabel(report),
    reason,
    detail: `Reporter: ${reporter.name}`,
  });
  return { email: reporter.email };
};

// ─── Get reports submitted by a user ─────────────────────────────────────────

export const getMyReportsService = async (userId: string): Promise<IReport[]> =>
  findReportsByUser(userId);
