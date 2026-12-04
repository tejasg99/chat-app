import pino from "pino";
import { env } from "../config/env.ts";

const isProd = env.nodeEnv === "production";
const isTest = env.nodeEnv === "test";

export const logger = pino({
  level: process.env.LOG_LEVEL ?? (isTest ? "silent" : isProd ? "info" : "debug"),
  transport:
    !isProd && !isTest
      ? {
          target: "pino-pretty",
          options: {
            colorize: true,
            translateTime: "SYS:standard",
            ignore: "pid,hostname",
          },
        }
      : undefined,
});
