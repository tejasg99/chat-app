import { Types } from "mongoose";
import { Message } from "../models/message.model.ts";
import { Report } from "../models/report.model.ts";
import { sealText } from "../utils/messageBox.ts";

/*
 * Seals text saved before sealing at rest existed (utils/messageBox.ts). Safe to run again
 * and while the app is live: each row is only changed if it still says what was read, so a
 * message edited meanwhile is left for the next run instead of being overwritten.
 */

const BATCH = 500;

export interface SealingReport {
  messages: number;
  reports: number;
}

const sealMessages = async (apply: boolean): Promise<number> => {
  const filter = { type: "text" as const, sealed: { $ne: true }, content: { $nin: ["", null] } };
  if (!apply) return Message.countDocuments(filter).exec();
  let done = 0;
  let after: Types.ObjectId | null = null;
  for (;;) {
    const rows: { _id: Types.ObjectId; content: string }[] = await Message.find({
      ...filter,
      ...(after && { _id: { $gt: after } }),
    })
      .sort({ _id: 1 })
      .limit(BATCH)
      .select("content")
      .lean<{ _id: Types.ObjectId; content: string }[]>()
      .exec();
    if (rows.length === 0) return done;
    after = rows[rows.length - 1]._id;
    const result = await Message.bulkWrite(
      rows.map((r) => ({
        updateOne: {
          filter: { _id: r._id, sealed: { $ne: true }, content: r.content },
          update: { $set: { content: sealText(r.content), sealed: true } },
          // Sealing isn't a change anyone made
          timestamps: false,
        },
      })),
      { ordered: false },
    );
    done += result.modifiedCount;
  }
};

/** Report copies keep what a message said; they're sealed like the messages */
const sealReports = async (apply: boolean): Promise<number> => {
  const filter = {
    evidence: { $elemMatch: { sealed: { $ne: true }, content: { $nin: ["", null] } } },
  };
  if (!apply) return Report.countDocuments(filter).exec();
  let done = 0;
  const cursor = Report.find(filter).select("evidence").cursor();
  for await (const report of cursor) {
    for (const e of report.evidence ?? []) {
      if (e.sealed || !e.content) continue;
      e.content = sealText(e.content);
      e.sealed = true;
    }
    report.markModified("evidence");
    await report.save({ timestamps: false });
    done += 1;
  }
  return done;
};

/** Counts (dry run) or seals what's still readable. */
export const sealPlaintextMessages = async (apply: boolean): Promise<SealingReport> => ({
  messages: await sealMessages(apply),
  reports: await sealReports(apply),
});
