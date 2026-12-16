import mongoose from "mongoose";
import { env } from "./env.ts";
import { logger } from "../utils/logger.ts";

export const connectDB = async (): Promise<void> => {
  try {
    // Don't add `sanitizeFilter: true` here: it wraps the app's own $in / $ne / $lt
    // filters too, and the chat list, sending, sessions and search all fail. Operator
    // objects from clients are stopped by input validation (test/integration/injection.test.ts).
    const conn = await mongoose.connect(env.mongoUri);
    logger.info(`MongoDB connected: ${conn.connection.host}`);
  } catch (error) {
    logger.error(
      `MongoDB connection failed: ${error instanceof Error ? error.message : String(error)}`,
    );
    process.exit(1);
  }
};
