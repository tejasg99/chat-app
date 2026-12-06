// Public URLs for the API and socket server, from NEXT_PUBLIC_* env vars.
// See .env.example.

/**
 * REST base URL, including the /api prefix. Defaults to the same-origin
 * /api path, which next.config.ts rewrites to the backend. Same-origin keeps
 * the refresh cookie first-party.
 */
export const API_URL = process.env.NEXT_PUBLIC_API_URL || "/api";

/** The socket connects straight to the API host, authenticating with a token. */
export const SOCKET_URL = process.env.NEXT_PUBLIC_SOCKET_URL || "http://localhost:5000";

/** Where the "Continue with Google" button sends the browser */
export const GOOGLE_AUTH_URL = `${API_URL}/auth/google`;
