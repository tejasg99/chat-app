/* eslint-disable no-console -- a CLI script that reports to the terminal */
/**
 * Database chores for the Playwright suite (client/e2e). Only ever touches a
 * database whose name ends in "_e2e", so it can't change a dev or real database.
 * Journeys sign up fresh users, so the database never needs wiping.
 *
 *   MONGODB_URI=mongodb://localhost:27017/chatapp_e2e tsx scripts/e2e-db.ts make-admin someone@example.com
 *   ... e2e-db.ts legacy-unverified someone@example.com
 *
 * legacy-unverified turns a fresh sign-up into an account like those from before
 * email verification: it can sign in, but can't start chats until verified.
 */
import mongoose from "mongoose";

const uri = process.env.MONGODB_URI ?? "mongodb://localhost:27017/chatapp_e2e";
const [command, arg] = process.argv.slice(2);

await mongoose.connect(uri);
try {
  const db = mongoose.connection.db;
  if (!db) throw new Error("Not connected");
  if (!db.databaseName.endsWith("_e2e")) {
    throw new Error(`Refusing to touch "${db.databaseName}": E2E databases end in _e2e`);
  }
  if (command === "make-admin" && arg) {
    const result = await db
      .collection("users")
      .updateOne({ email: arg.toLowerCase() }, { $set: { role: "admin" } });
    if (result.matchedCount !== 1) throw new Error(`No user ${arg}`);
    console.log(`${arg} is now an admin`);
  } else if (command === "legacy-unverified" && arg) {
    const user = await db
      .collection("users")
      .findOneAndUpdate({ email: arg.toLowerCase() }, { $unset: { pendingSignup: 1 } });
    if (!user) throw new Error(`No user ${arg}`);
    // Printed alone, for the caller to read
    console.log(String(user._id));
  } else {
    throw new Error("Usage: e2e-db.ts make-admin|legacy-unverified <email>");
  }
} finally {
  await mongoose.disconnect();
}
