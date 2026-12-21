import type { IncomingMessage } from "http";
import proxyaddr from "proxy-addr";

export type TrustProxy = boolean | number | string;

/**
 * The client's address for a request Express never sees (the socket handshake),
 * following the same rules as Express's `trust proxy`: walk back through
 * X-Forwarded-For for as long as the address in hand is a proxy we trust.
 */
export const createClientIp = (trust: TrustProxy): ((req: IncomingMessage) => string) => {
  const trusts =
    typeof trust === "string"
      ? proxyaddr.compile(trust.split(",").map((part) => part.trim()))
      : (_addr: string, hop: number) => (typeof trust === "number" ? hop < trust : trust);
  return (req) => proxyaddr(req, trusts) ?? "";
};

/**
 * Sockets connect straight to the API host while REST calls come through the web
 * app, so a socket passes one proxy fewer. Counting the REST hops for it would let
 * a client put any address it likes in X-Forwarded-For.
 */
export const socketTrustFor = (trust: TrustProxy): TrustProxy =>
  typeof trust === "number" ? Math.max(trust - 1, 0) : trust;
