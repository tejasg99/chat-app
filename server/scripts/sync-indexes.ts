/* eslint-disable no-console -- a CLI script that reports to the terminal */
/**
 * Release step: makes every collection's indexes match the schemas.
 *
 *   npm run migrate:indexes                # dry run: lists what would change
 *   npm run migrate:indexes -- --apply     # builds missing indexes, drops stale ones
 *
 * In production: `npm run migrate:indexes:prod [-- --apply]` (runs the compiled script).
 *
 * Mongoose builds missing indexes when the app starts, but never drops old
 * ones. Indexes replaced in Milestone 5 (the three single chat-list indexes)
 * keep slowing writes until this runs. It also creates the collections added
 * since the first deploy (sessions, chatmemberstates) with their TTL and
 * unique indexes before traffic reaches them.
 */
import mongoose from "mongoose";
import { connectDB } from "../config/db.ts";
import { AuthToken } from "../models/authToken.model.ts";
import { Chat } from "../models/chat.model.ts";
import { ChatMemberState } from "../models/chatMemberState.model.ts";
import { CRYPTO_MODELS } from "../models/crypto.model.ts";
import { GroupRoster } from "../models/groupRoster.model.ts";
import { Message } from "../models/message.model.ts";
import { ModerationLog } from "../models/moderationLog.model.ts";
import { PhotoDeletion } from "../models/photoDeletion.model.ts";
import { Report } from "../models/report.model.ts";
import { Session } from "../models/session.model.ts";
import { User } from "../models/user.model.ts";

const MODELS = [
  User,
  Session,
  AuthToken,
  Chat,
  ChatMemberState,
  GroupRoster,
  Message,
  PhotoDeletion,
  Report,
  ModerationLog,
  ...CRYPTO_MODELS,
] as mongoose.Model<unknown>[];

const apply = process.argv.includes("--apply");

const run = async (): Promise<void> => {
  await connectDB();
  let changes = 0;

  for (const model of MODELS) {
    await model.createCollection().catch(() => {}); // exists already: fine
    const { toCreate, toDrop } = await model.diffIndexes();
    const name = model.collection.collectionName;
    if (!toCreate.length && !toDrop.length) {
      console.log(`${name}: up to date`);
      continue;
    }
    changes += toCreate.length + toDrop.length;
    for (const spec of toCreate) console.log(`${name}: create ${JSON.stringify(spec)}`);
    for (const index of toDrop) console.log(`${name}: drop ${index}`);
    if (apply) await model.syncIndexes();
  }

  console.log(
    !changes
      ? "All indexes match the schemas."
      : apply
        ? `Applied ${changes} index change(s).`
        : `${changes} index change(s) pending. Re-run with --apply to make them.`,
  );
  await mongoose.disconnect();
};

run().catch(async (err) => {
  console.error("Index sync failed:", err);
  await mongoose.disconnect();
  process.exit(1);
});
