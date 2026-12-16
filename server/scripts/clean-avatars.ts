/* eslint-disable no-console -- a CLI script that reports to the terminal */
/**
 * Release step for databases from before Milestone 10, when a profile or group
 * could have any URL as its avatar. Run it once the new version is live.
 *
 *   npm run migrate:avatars                # dry run: lists what would change
 *   npm run migrate:avatars -- --apply     # makes the changes
 *
 * In production: `npm run migrate:avatars:prod [-- --apply]`.
 *
 *   - Avatars that aren't our uploads or Google photos are cleared. Their owners
 *     see initials until they upload a photo.
 *   - Our own uploads get their Cloudinary id stored, so they are deleted when
 *     replaced. One used by several profiles is listed and left for a person to
 *     look at: someone may have copied another person's photo URL.
 */
import mongoose from "mongoose";
import { connectDB } from "../config/db.ts";
import { env } from "../config/env.ts";
import { redisClient } from "../config/redis.ts";
import { cleanAvatars, type AvatarHolder } from "../services/avatarCleanup.service.ts";

const apply = process.argv.includes("--apply");

const list = (title: string, holders: AvatarHolder[]): void => {
  if (!holders.length) return;
  console.log(`\n${title}`);
  for (const h of holders) console.log(`  ${h.kind} ${h.id}  ${h.avatar}`);
};

const run = async (): Promise<void> => {
  // Without it our own uploads look like someone else's and would be cleared
  if (!env.cloudinaryCloudName) {
    throw new Error("Set CLOUDINARY_CLOUD_NAME to the cloud this database's uploads went to");
  }
  await connectDB();
  const { foreign, missingId, shared } = await cleanAvatars(env.cloudinaryCloudName, apply);

  list(apply ? "Cleared (not ours or Google's):" : "To clear (not ours or Google's):", foreign);
  list("Used by more than one profile, check by hand:", shared);
  console.log(
    `\n${foreign.length} to clear, ${missingId.length} missing their Cloudinary id, ${shared.length} shared.` +
      (apply ? " Applied." : " Re-run with --apply to make the changes."),
  );
  await mongoose.disconnect();
  // Changing a user clears their cached copy, which opened this; left open, the script never exits
  redisClient.disconnect();
};

run().catch(async (err) => {
  console.error("Avatar cleanup failed:", err);
  await mongoose.disconnect();
  process.exit(1);
});
