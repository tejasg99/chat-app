import mongoose from "mongoose";
import { inject, beforeAll, afterAll, afterEach } from "vitest";
// Register every model so populate() works no matter which module a test imports
import "../../models/user.model.ts";
import "../../models/chat.model.ts";
import "../../models/message.model.ts";
import "../../models/report.model.ts";
import "../../models/session.model.ts";
import "../../models/chatMemberState.model.ts";
import "../../models/authToken.model.ts";
import "../../models/moderationLog.model.ts";
import "../../models/crypto.model.ts";

/**
 * Connects mongoose to a database private to this test file's worker and
 * wipes every collection after each test. Call once at the top of a test file.
 */
export const useTestDb = (): void => {
  beforeAll(async () => {
    const dbName = `test_${process.env.VITEST_POOL_ID ?? "0"}_${process.pid}`;
    await mongoose.connect(inject("mongoUri"), { dbName });
    // Make sure indexes exist so unique constraints behave like production
    await Promise.all(Object.values(mongoose.models).map((m) => m.syncIndexes()));
  });

  afterEach(async () => {
    const collections = await mongoose.connection.db!.collections();
    await Promise.all(collections.map((c) => c.deleteMany({})));
  });

  afterAll(async () => {
    await mongoose.connection.dropDatabase();
    await mongoose.disconnect();
  });
};
