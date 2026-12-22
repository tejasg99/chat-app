import { ApiError } from "../utils/ApiError.ts";
import { isObjectId } from "../utils/objectId.ts";
import {
  createReport,
  findReportById,
  findDuplicateReport,
  findAllReports,
  updateReportStatus,
  findReportsByUser,
} from "../repositories/report.repository.ts";
import { findMessageById } from "../repositories/message.repository.ts";
import { findUserById } from "../repositories/auth.repository.ts";
import { User } from "../models/user.model.ts";
import { Message } from "../models/message.model.ts";
import { photoUrl } from "../utils/photoUrl.ts";
import { recordModeration } from "./moderationLog.service.ts";
import type {
  IReport,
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
  /** The reported user, or the sender of the reported message */
  user: { _id: string; name: string; email: string; isBanned: boolean; isDeleted: boolean } | null;
  /** Only for message reports */
  message: { _id: string; content: string; type: string; isDeleted: boolean } | null;
}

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
  const users = await User.find({ _id: { $in: [...userIds] } })
    .select("name email isBlocked deletedAt")
    .lean<LeanUser[]>()
    .exec();
  const userById = new Map(users.map((u) => [String(u._id), u]));

  return reports.map((r) => {
    const reporterId = String((r.reportedBy as unknown as { _id?: unknown })?._id ?? r.reportedBy);
    const reporter = userById.get(reporterId);
    const message = r.targetType === "message" ? messageById.get(String(r.targetId)) : undefined;
    const targetUserId = message ? String(message.sender) : String(r.targetId);
    return {
      _id: String(r._id),
      reason: r.reason,
      description: r.description ?? "",
      status: r.status,
      createdAt: r.createdAt.toISOString(),
      reportedBy: reporter ? { _id: reporterId, name: reporter.name } : null,
      targetType: r.targetType,
      user: userSummary(userById.get(targetUserId)),
      message: message
        ? {
            _id: String(message._id),
            // A photo is a link that works for this admin, while the report exists (S18)
            content: message.isDeleted
              ? ""
              : message.type === "image"
                ? photoUrl({
                    messageId: String(message._id),
                    viewerId: adminId,
                    scope: "report",
                  })
                : message.content,
            type: message.type,
            isDeleted: message.isDeleted,
          }
        : null,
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
}): Promise<IReport> => {
  const { reportedBy, targetType, targetId, reason, description } = input;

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
  } else {
    const message = await findMessageById(targetId);
    if (!message) throw new ApiError(404, "Reported message not found");
  }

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
  });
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
