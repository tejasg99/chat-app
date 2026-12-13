/* eslint-disable no-console -- a CLI script that reports to the terminal */
/**
 * Release step for databases from before Milestone 2: removes the plaintext
 * `refreshToken` field from user documents. Sessions now live in the sessions
 * collection with hashed tokens, and nothing reads the old field, but its values
 * would still let anyone with database read access act as those users until
 * they expire.
 *
 *   npm run migrate:legacy-tokens                # dry run: counts affected users
 *   npm run migrate:legacy-tokens -- --apply     # removes the field
 *
 * In production: `npm run migrate:legacy-tokens:prod [-- --apply]`.
 * Users who last signed in before Milestone 2 sign in once more either way.
 */
import mongoose from "mongoose";
import { connectDB } from "../config/db.ts";
import { User } from "../models/user.model.ts";

const apply = process.argv.includes("--apply");

const run = async (): Promise<void> => {
  await connectDB();
  // The field is no longer in the schema, so go to the collection directly
  const users = User.collection;
  const filter = { refreshToken: { $exists: true } };
  const count = await users.countDocuments(filter);

  if (!count) console.log("No users carry a legacy refresh token.");
  else if (!apply)
    console.log(`${count} user(s) carry a legacy refresh token. Re-run with --apply to remove it.`);
  else {
    const { modifiedCount } = await users.updateMany(filter, { $unset: { refreshToken: "" } });
    console.log(`Removed the legacy refresh token from ${modifiedCount} user(s).`);
  }
  await mongoose.disconnect();
};

run().catch(async (err) => {
  console.error("Legacy token cleanup failed:", err);
  await mongoose.disconnect();
  process.exit(1);
});
