/* eslint-disable no-console -- a CLI script that reports to the terminal */
/**
 * Release step for sealing message text at rest (utils/messageBox.ts). New messages are
 * sealed as they're saved; this seals the ones saved before. Run it once the new version
 * is live: that version reads both, so nothing breaks in between.
 *
 *   npm run migrate:seal-messages                # dry run: counts what would change
 *   npm run migrate:seal-messages -- --apply     # seals them
 *
 * In production: `npm run migrate:seal-messages:prod [-- --apply]`, with the same
 * MESSAGE_ENCRYPTION_KEY / TWO_FACTOR_ENCRYPTION_KEY as the running server.
 * Safe to run again if it stops halfway.
 */
import mongoose from "mongoose";
import { connectDB } from "../config/db.ts";
import { redisClient } from "../config/redis.ts";
import { sealPlaintextMessages } from "../services/messageSealing.service.ts";

const apply = process.argv.includes("--apply");

const run = async (): Promise<void> => {
  await connectDB();
  const { messages, reports } = await sealPlaintextMessages(apply);
  console.log(
    `${messages} message(s) and ${reports} report(s) ${apply ? "sealed" : "to seal"}.` +
      (apply ? "" : " Re-run with --apply to make the changes."),
  );
  await mongoose.disconnect();
  redisClient.disconnect();
};

run().catch(async (err) => {
  console.error("Sealing messages failed:", err);
  await mongoose.disconnect();
  process.exit(1);
});
