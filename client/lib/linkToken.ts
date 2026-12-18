/*
 * Links we email carry their token in the URL fragment (/verify-email#token=...).
 * Browsers never send a fragment to a server, so the token stays out of request
 * logs and Referer headers. Once read, it's removed from the address bar too.
 */

let taken: { path: string; token: string } | null = null;

/**
 * The token from this page's link, or null if it has none. Safe to call more than
 * once (React runs effects twice in development): later calls return the same token.
 */
export function takeLinkToken(): string | null {
  const token = new URLSearchParams(window.location.hash.slice(1)).get("token");
  if (token) {
    taken = { path: window.location.pathname, token };
    window.history.replaceState(null, "", window.location.pathname);
    return token;
  }
  return taken?.path === window.location.pathname ? taken.token : null;
}
