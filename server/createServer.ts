import { createServer as createHttpServer, type Server as HttpServer } from "http";
import app from "./app.ts";
import { initSocket, type InitSocketOptions, type IoServer } from "./sockets/index.ts";

export interface AppServer {
  app: typeof app;
  httpServer: HttpServer;
  io: IoServer;
  /** Closes Socket.io (and with it the HTTP server) plus the adapter's Redis clients. */
  close: () => Promise<void>;
}

/**
 * Builds the Express app, HTTP server and Socket.io server without listening
 * on a port and without connecting Mongo or the cache Redis client.
 * `server.ts` handles those for real runs; tests call this directly.
 */
export const buildServer = async (options: InitSocketOptions = {}): Promise<AppServer> => {
  const httpServer = createHttpServer(app);
  const { io, close } = await initSocket(httpServer, options);
  return { app, httpServer, io, close };
};
