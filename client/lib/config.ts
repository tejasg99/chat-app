// Public URLs for the API and socket server, from NEXT_PUBLIC_* env vars.
// See .env.example. The fallbacks match the server's local defaults.

/** REST base URL, including the /api prefix */
export const API_URL = process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:5000/api";

export const SOCKET_URL = process.env.NEXT_PUBLIC_SOCKET_URL ?? "http://localhost:5000";

/** Where the "Continue with Google" button sends the browser */
export const GOOGLE_AUTH_URL = `${API_URL}/auth/google`;
