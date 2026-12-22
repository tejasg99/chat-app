import { Message } from "../models/message.model.ts";
import { ownMessagePhoto } from "../utils/avatarUrl.ts";

export interface PhotoMigrationReport {
  /** Made private (or would be, on a dry run) */
  moved: string[];
  /** One file in messages of more than one person. Someone may have copied the address. */
  shared: { publicId: string; messages: string[] }[];
  /** Not a photo we stored: these stop showing */
  foreign: string[];
  failed: { message: string; error: string }[];
}

type Row = { _id: unknown; sender: unknown; content: string };
type MakePrivate = (publicId: string) => Promise<{ version?: number; format?: string }>;

/**
 * Makes photos from before Milestone 13 private (S18) and moves where they are kept
 * out of the message text. Safe to stop and run again: a message is only written once
 * its file has moved, and until then its photo still shows.
 */
export const migratePhotos = async (
  cloudName: string,
  apply: boolean,
  makePrivate: MakePrivate,
): Promise<PhotoMigrationReport> => {
  const report: PhotoMigrationReport = { moved: [], shared: [], foreign: [], failed: [] };
  const rows = await Message.find({
    type: "image",
    isDeleted: false,
    "image.publicId": { $exists: false },
  })
    .select("sender content")
    .sort({ _id: 1 })
    .lean<Row[]>()
    .exec();

  const byFile = new Map<string, Row[]>();
  for (const row of rows) {
    const photo = ownMessagePhoto(row.content, cloudName);
    if (!photo) report.foreign.push(String(row._id));
    else byFile.set(photo.publicId, [...(byFile.get(photo.publicId) ?? []), row]);
  }

  for (const [publicId, users] of byFile) {
    const messages = users.map((r) => String(r._id));
    if (new Set(users.map((r) => String(r.sender))).size > 1) {
      report.shared.push({ publicId, messages });
      continue;
    }
    if (apply) {
      try {
        const { version, format } = await makePrivate(publicId);
        await Message.updateMany(
          { _id: { $in: messages }, isDeleted: false },
          {
            $set: {
              content: "Photo",
              "image.publicId": publicId,
              ...(version && { "image.version": version }),
              ...(format && { "image.format": format }),
            },
          },
          { timestamps: false },
        ).exec();
      } catch (err) {
        const error = (err as { message?: string })?.message ?? String(err);
        messages.forEach((message) => report.failed.push({ message, error }));
        continue;
      }
    }
    report.moved.push(...messages);
  }
  return report;
};
