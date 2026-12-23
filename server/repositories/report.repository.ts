import type { Types } from "mongoose";
import { Report } from "../models/report.model.ts";
import type { IReport, IReportEvidence, ReportStatus, ReportTargetType } from "../types/index.ts";

/** Evidence is deleted this long after a report is resolved or dismissed (S23) */
export const EVIDENCE_RETENTION_DAYS = 90;

export const createReport = async (data: Partial<IReport>): Promise<IReport> => {
  const report = new Report(data);
  return report.save();
};

export const findReportById = async (reportId: string): Promise<IReport | null> =>
  Report.findById(reportId)
    .populate("reportedBy", "name")
    .populate("reviewedBy", "name")
    .lean<IReport>()
    .exec();

/** The kept copy of a message, from any report that still has one (S23). */
export const findEvidenceCopy = async (messageId: string): Promise<IReportEvidence | null> => {
  // With the photo: another report may hold the same message as one it couldn't open (M15)
  const report = await Report.findOne({ evidence: { $elemMatch: { messageId, type: "image" } } })
    .select("evidence")
    .lean<Pick<IReport, "evidence">>()
    .exec();
  return (
    report?.evidence?.find((e) => String(e.messageId) === messageId && e.type === "image") ?? null
  );
};

/** Reports whose evidence is past its retention, with the photos the copies hold. */
export const findExpiredEvidence = async (
  now = new Date(),
  limit = 100,
): Promise<Pick<IReport, "_id" | "evidence">[]> =>
  Report.find({ evidenceUntil: { $lte: now }, evidence: { $exists: true } })
    .select("evidence")
    .limit(limit)
    .lean<Pick<IReport, "_id" | "evidence">[]>()
    .exec();

export const dropEvidence = async (reportIds: Types.ObjectId[]): Promise<void> => {
  if (reportIds.length === 0) return;
  await Report.updateMany({ _id: { $in: reportIds } }, { $unset: { evidence: 1 } }).exec();
};

export const findDuplicateReport = async (
  reportedBy: string,
  targetId: string,
  targetType: ReportTargetType,
): Promise<IReport | null> =>
  Report.findOne({ reportedBy, targetId, targetType }).lean<IReport>().exec();

export const findAllReports = async (
  status?: ReportStatus,
  page = 1,
  limit = 20,
): Promise<{ reports: IReport[]; total: number }> => {
  const filter = status ? { status } : {};
  const skip = (page - 1) * limit;

  const [reports, total] = await Promise.all([
    Report.find(filter)
      .populate("reportedBy", "name")
      .sort({ createdAt: -1 })
      .skip(skip)
      .limit(limit)
      .lean<IReport[]>()
      .exec(),
    Report.countDocuments(filter).exec(),
  ]);

  return { reports, total };
};

export const updateReportStatus = async (
  reportId: string,
  status: ReportStatus,
  reviewedBy: string,
): Promise<IReport | null> => {
  // Plain strings only, written with $set, so no value can act as an operator
  if (typeof status !== "string" || typeof reviewedBy !== "string") return null;
  const update: Record<string, unknown> = { status, reviewedBy };
  if (status === "resolved" || status === "dismissed") {
    // Closing starts the clock on the evidence
    update.closedAt = new Date();
    update.evidenceUntil = new Date(Date.now() + EVIDENCE_RETENTION_DAYS * 24 * 60 * 60 * 1000);
  }
  return Report.findByIdAndUpdate(
    reportId,
    { $set: update },
    { returnDocument: "after", runValidators: true },
  )
    .lean<IReport>()
    .exec();
};

export const findReportsByUser = async (userId: string): Promise<IReport[]> =>
  Report.find({ reportedBy: userId }).sort({ createdAt: -1 }).lean<IReport[]>().exec();
