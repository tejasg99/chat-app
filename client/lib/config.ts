// Public URLs for the API and socket server, from NEXT_PUBLIC_* env vars.
// See .env.example.

const LOOPBACK = new Set(["localhost", "127.0.0.1", "[::1]"]);
const pageHostname = typeof window === "undefined" ? undefined : window.location.hostname;

/**
 * A configured URL pointing at localhost means "the machine serving this page"
 * in development. When the page itself was opened by another name (a phone on
 * the LAN at http://192.168.1.10:3000), localhost would be the phone, so use the
 * page's host instead, keeping the port and path. Relative URLs and real hosts
 * are returned unchanged.
 */
export function resolveLocalUrl(configured: string, hostname?: string): string {
  if (!hostname || LOOPBACK.has(hostname)) return configured;
  let url: URL;
  try {
    url = new URL(configured);
  } catch {
    return configured; // relative, e.g. "/api"
  }
  if (!LOOPBACK.has(url.hostname)) return configured;
  url.hostname = hostname;
  return url.pathname === "/" ? url.origin : `${url.origin}${url.pathname.replace(/\/$/, "")}`;
}

/**
 * Like resolveLocalUrl, but a localhost API URL becomes the same-origin path
 * (e.g. "/api") off localhost: next.config.ts proxies it to the API, so a phone
 * needs no second host, port or CORS, and the refresh cookie stays first-party.
 */
export function resolveApiUrl(configured: string, hostname?: string): string {
  const resolved = resolveLocalUrl(configured, hostname);
  if (resolved === configured) return configured;
  return new URL(configured).pathname.replace(/\/$/, "") || "/api";
}

/**
 * REST base URL, including the /api prefix. Defaults to the same-origin
 * /api path, which next.config.ts rewrites to the backend. Same-origin keeps
 * the refresh cookie first-party, and works from any device unchanged.
 */
export const API_URL = resolveApiUrl(process.env.NEXT_PUBLIC_API_URL || "/api", pageHostname);

/**
 * Address of a message photo. The server gives a path on the API ("/api/photos/…");
 * local previews (blob:) are used as they are.
 */
export function photoSrc(content: string, apiUrl = API_URL): string {
  if (!content.startsWith("/api/") || !URL.canParse(apiUrl)) return content;
  return new URL(apiUrl).origin + content;
}

/** The socket connects straight to the API host, authenticating with a token. */
export const SOCKET_URL = resolveLocalUrl(
  process.env.NEXT_PUBLIC_SOCKET_URL || "http://localhost:5000",
  pageHostname,
);

/** Where the "Continue with Google" button sends the browser */
export const GOOGLE_AUTH_URL = `${API_URL}/auth/google`;

/** Longest an API request may wait for an answer. Uploads use UPLOAD_TIMEOUT_MS. */
export const REQUEST_TIMEOUT_MS = 20_000;

/** Image uploads can take a while on a slow connection. */
export const UPLOAD_TIMEOUT_MS = 120_000;
