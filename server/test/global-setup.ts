import { MongoMemoryServer } from "mongodb-memory-server";
import type { TestProject } from "vitest/node";

declare module "vitest" {
  export interface ProvidedContext {
    mongoUri: string;
  }
}

// Starts a single in-memory mongod for the whole run. Set TEST_MONGODB_URI
// (e.g. mongodb://localhost:27017) to use the docker-compose Mongo instead.
export default async function setup(project: TestProject) {
  if (process.env.TEST_MONGODB_URI) {
    project.provide("mongoUri", process.env.TEST_MONGODB_URI);
    return;
  }

  const mongod = await MongoMemoryServer.create({ instance: { launchTimeout: 60_000 } });
  project.provide("mongoUri", mongod.getUri());

  return async () => {
    await mongod.stop();
  };
}
