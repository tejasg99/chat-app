import { vi, beforeEach } from "vitest";

// Every ioredis client in the app becomes an in-memory mock.
vi.mock("ioredis", async () => {
  const { default: RedisMock } = await import("ioredis-mock");
  return { default: RedisMock, Redis: RedisMock };
});

beforeEach(async () => {
  // ioredis-mock shares data between instances; start every test empty
  const { redisClient } = await import("../config/redis.ts");
  await redisClient.flushall();
});
