import type { Request } from "express";

/** A little over the largest image the upload routes take (5 MB) */
const MAX_DISCARD_BYTES = 6 * 1024 * 1024;

/**
 * Throws the rest of the body away as it arrives. Answering while the client is
 * still sending resets the connection, and it would see a network error
 * instead of why it was refused. Past the limit it's answered anyway.
 */
export const discardBody = (req: Request): Promise<void> =>
  new Promise((resolve) => {
    if (req.complete || req.destroyed) return resolve();
    let seen = 0;
    req.on("data", (chunk: Buffer) => {
      seen += chunk.length;
      if (seen > MAX_DISCARD_BYTES) resolve();
    });
    req.once("end", resolve).once("close", resolve).once("error", resolve);
  });
