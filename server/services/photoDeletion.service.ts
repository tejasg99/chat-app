import { Message } from "../models/message.model.ts";
import { PhotoDeletion, type IPhotoDeletion } from "../models/photoDeletion.model.ts";
import { Report } from "../models/report.model.ts";
import { logger } from "../utils/logger.ts";
import { notExpired } from "../utils/timer.ts";
import { destroyPhoto } from "./upload.service.ts";
import type { StoredPhoto } from "../types/index.ts";

/*
 * Deleting message photos (M14). A photo whose message is deleted or expires goes
 * into a queue in Mongo and is deleted from storage from there, so a Cloudinary
 * outage delays the deletion instead of losing it. The API stops serving the photo
 * the moment its message goes (services/photo.service.ts); this removes the file.
 *
 * A file still used by a live message or by a report's evidence copy (S23) isn't
 * deleted. Purging the evidence queues it again (services/report.service.ts).
 */

const RETRY_BASE_MS = 60_000;
const RETRY_MAX_MS = 6 * 60 * 60 * 1000;

/** How long to wait before attempt number `attempts + 1` */
export const retryDelayMs = (attempts: number): number =>
  Math.min(RETRY_BASE_MS * 2 ** Math.max(0, attempts - 1), RETRY_MAX_MS);

/** Whether a message that isn't deleted or expired, or a report's evidence, still uses it */
const isStillUsed = async (publicId: string): Promise<boolean> =>
  !!(
    (await Message.exists({ "image.publicId": publicId, isDeleted: false, ...notExpired() })) ||
    (await Report.exists({ "evidence.image.publicId": publicId }))
  );

/** One attempt. True when the job is done (deleted, or still in use and dropped). */
const attempt = async (job: Pick<IPhotoDeletion, "publicId" | "attempts">): Promise<boolean> => {
  const { publicId } = job;
  try {
    if (!(await isStillUsed(publicId))) await destroyPhoto(publicId);
    await PhotoDeletion.deleteOne({ publicId }).exec();
    return true;
  } catch (err) {
    const attempts = job.attempts + 1;
    logger.warn({ err, publicId, attempts }, "Couldn't delete a photo; will try again");
    await PhotoDeletion.updateOne(
      { publicId },
      {
        $set: {
          attempts,
          nextAttemptAt: new Date(Date.now() + retryDelayMs(attempts)),
          lastError: err instanceof Error ? err.message.slice(0, 300) : String(err).slice(0, 300),
        },
      },
    ).exec();
    return false;
  }
};

const publicIdsOf = (photos: (StoredPhoto | undefined | null)[]): string[] => [
  ...new Set(photos.map((p) => p?.publicId).filter((id): id is string => !!id)),
];

/**
 * Writes the deletions down without trying them. Call it before wiping the record
 * that points at a file: if the process dies in between, the queue still has it,
 * and the file is kept for as long as that record still uses it.
 */
export const enqueuePhotoDeletion = async (
  ...photos: (StoredPhoto | undefined | null)[]
): Promise<string[]> => {
  const ids = publicIdsOf(photos);
  if (ids.length === 0) return ids;
  await PhotoDeletion.bulkWrite(
    ids.map((publicId) => ({
      updateOne: {
        filter: { publicId },
        update: { $setOnInsert: { publicId, attempts: 0, nextAttemptAt: new Date() } },
        upsert: true,
      },
    })),
    { ordered: false },
  );
  return ids;
};

/**
 * Queues the photos' files for deletion and tries each once straight away. Never
 * throws for a storage failure: that's what the queue is for.
 */
export const queuePhotoDeletion = async (
  ...photos: (StoredPhoto | undefined | null)[]
): Promise<void> => {
  for (const publicId of await enqueuePhotoDeletion(...photos)) {
    await attempt({ publicId, attempts: 0 });
  }
};

/** Works through deletions that are due (the sweeper calls this). Returns how many finished. */
export const processDuePhotoDeletions = async (limit = 50): Promise<number> => {
  const due = await PhotoDeletion.find({ nextAttemptAt: { $lte: new Date() } })
    .sort({ nextAttemptAt: 1 })
    .limit(limit)
    .lean<IPhotoDeletion[]>()
    .exec();
  let done = 0;
  for (const job of due) if (await attempt(job)) done += 1;
  return done;
};
