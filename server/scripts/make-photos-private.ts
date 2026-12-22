/* eslint-disable no-console -- a CLI script that reports to the terminal */
/**
 * Release step for photos sent before Milestone 13, when anyone with a photo's
 * address could open it. Run it once the new version is live.
 *
 *   npm run migrate:photos                # dry run: counts what would change
 *   npm run migrate:photos -- --apply     # makes the photos private
 *
 * In production: `npm run migrate:photos:prod [-- --apply]`.
 *
 * Old addresses stop working, on Cloudinary's CDN too (give it a few minutes).
 * Safe to run again if it stops halfway. A photo used by several people is listed
 * and left for a person to look at.
 */
import mongoose from "mongoose";
import { connectDB } from "../config/db.ts";
import { env } from "../config/env.ts";
import { redisClient } from "../config/redis.ts";
import { migratePhotos } from "../services/photoMigration.service.ts";
import { makePhotoPrivate } from "../services/upload.service.ts";

const apply = process.argv.includes("--apply");

const run = async (): Promise<void> => {
  if (!env.cloudinaryCloudName || (apply && !(env.cloudinaryApiKey && env.cloudinaryApiSecret))) {
    throw new Error("Set the CLOUDINARY_* values of the cloud this database's photos went to");
  }
  await connectDB();
  const report = await migratePhotos(env.cloudinaryCloudName, apply, makePhotoPrivate);

  if (report.shared.length) {
    console.log("\nSent by more than one person, still public, check by hand:");
    for (const s of report.shared)
      console.log(`  ${s.publicId}  messages ${s.messages.join(", ")}`);
  }
  if (report.foreign.length) {
    console.log("\nNot stored by us, so they no longer show:");
    for (const id of report.foreign) console.log(`  message ${id}`);
  }
  if (report.failed.length) {
    console.log("\nFailed, still public. Run this again:");
    for (const f of report.failed) console.log(`  message ${f.message}  ${f.error}`);
  }
  console.log(
    `\n${report.moved.length} photo(s) ${apply ? "made private" : "to make private"}, ` +
      `${report.shared.length} shared, ${report.foreign.length} not ours, ${report.failed.length} failed.` +
      (apply ? "" : " Re-run with --apply to make the changes."),
  );
  await mongoose.disconnect();
  redisClient.disconnect();
  if (report.failed.length) process.exitCode = 1;
};

run().catch(async (err) => {
  console.error("Making photos private failed:", err);
  await mongoose.disconnect();
  process.exit(1);
});
