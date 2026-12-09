/**
 * One-off migration (Milestone 5, S8): gives every existing direct chat its
 * `directKey` so the unique index covers it, then builds the indexes.
 *
 *   npx tsx scripts/backfill-direct-keys.ts           # dry run, reports only
 *   npx tsx scripts/backfill-direct-keys.ts --apply   # writes
 *
 * If a pair already has more than one DM (the race this index now prevents),
 * the oldest keeps the key and the others are listed for a human to merge or
 * deactivate. They stay readable either way.
 */
import mongoose, { Types } from "mongoose";
import { connectDB } from "../config/db.ts";
import { Chat, directKeyFor } from "../models/chat.model.ts";
import { logger } from "../utils/logger.ts";

const apply = process.argv.includes("--apply");

const run = async (): Promise<void> => {
  await connectDB();

  const legacy = await Chat.find({ type: "direct", directKey: { $exists: false } })
    .select("_id members createdAt")
    .sort({ createdAt: 1 })
    .lean<{ _id: Types.ObjectId; members: Types.ObjectId[]; createdAt: Date }[]>()
    .exec();

  const taken = new Set(
    (await Chat.distinct("directKey", { directKey: { $type: "string" } }).exec()).map(String),
  );

  let keyed = 0;
  const duplicates: { key: string; chatId: string }[] = [];

  for (const chat of legacy) {
    if (chat.members.length !== 2) {
      logger.warn({ chatId: String(chat._id) }, "Direct chat without exactly 2 members, skipped");
      continue;
    }
    const key = directKeyFor(String(chat.members[0]), String(chat.members[1]));
    if (taken.has(key)) {
      duplicates.push({ key, chatId: String(chat._id) });
      continue;
    }
    taken.add(key);
    keyed++;
    if (apply) await Chat.updateOne({ _id: chat._id }, { $set: { directKey: key } }).exec();
  }

  logger.info(
    { legacy: legacy.length, keyed, duplicates: duplicates.length, apply },
    apply ? "Backfill done" : "Dry run (pass --apply to write)",
  );
  for (const d of duplicates) logger.warn(d, "Duplicate direct chat left without a key");

  if (apply) {
    await Chat.syncIndexes();
    logger.info("Chat indexes synced");
  }
  await mongoose.disconnect();
};

run().catch(async (err) => {
  logger.error({ err }, "Backfill failed");
  await mongoose.disconnect();
  process.exit(1);
});
