import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";
import { buildCsp } from "@/lib/csp";

// Auth route prefixes
const AUTH_ROUTES = ["/login", "/signup"];
// Protected route matcher — everything under /(main)/
const PROTECTED_ROUTES = ["/chats", "/settings", "/admin"];

/**
 * Set by the API alongside the httpOnly refresh-token cookie, with the same
 * lifetime. It only says "a session probably exists"; the real check is the
 * silent refresh the app does on load. (The access token is never in a cookie,
 * so checking for it here used to bounce people to /login after 15 minutes.)
 */
const SESSION_HINT_COOKIE = "hasSession";

/**
 * The API refuses REST calls without this header (server/middlewares/
 * webProxy.middleware.ts), so nobody can skip this app, call the API host
 * directly and make up their own IP address for the rate limits. Server side
 * only: never give the variable a NEXT_PUBLIC_ name.
 */
const API_SECRET_HEADER = "x-web-proxy-secret";

function forwardToApi(request: NextRequest) {
  const headers = new Headers(request.headers);
  // Whatever the browser sent under this name is not ours
  headers.delete(API_SECRET_HEADER);
  const secret = process.env.WEB_PROXY_SECRET;
  if (secret) headers.set(API_SECRET_HEADER, secret);
  // next.config.ts rewrites the request to the API with these headers
  return NextResponse.next({ request: { headers } });
}

/**
 * Lets a page through with its Content Security Policy (lib/csp.ts). Next reads the
 * nonce from the request header to put it on its own scripts, and app/layout.tsx
 * reads x-nonce; the response header is what the browser enforces. With
 * CSP_REPORT_ONLY=true browsers only log violations, to try a policy on a deploy.
 */
function pageWithCsp(request: NextRequest) {
  const nonce = btoa(crypto.randomUUID());
  // The Host header, not nextUrl: in development nextUrl says localhost even on a phone
  const host = request.headers.get("host") ?? request.nextUrl.host;
  const csp = buildCsp({
    nonce,
    hostname: host.replace(/:\d+$/, ""),
    socketUrl: process.env.NEXT_PUBLIC_SOCKET_URL || "http://localhost:5000",
    apiUrl: process.env.NEXT_PUBLIC_API_URL,
    cloudName: process.env.CLOUDINARY_CLOUD_NAME,
    development: process.env.NODE_ENV === "development",
  });

  const headers = new Headers(request.headers);
  headers.set("x-nonce", nonce);
  headers.set("content-security-policy", csp);
  const response = NextResponse.next({ request: { headers } });
  const reportOnly = process.env.CSP_REPORT_ONLY === "true";
  response.headers.set(
    reportOnly ? "content-security-policy-report-only" : "content-security-policy",
    csp,
  );
  return response;
}

export function proxy(request: NextRequest) {
  const { pathname } = request.nextUrl;

  if (pathname.startsWith("/api/")) return forwardToApi(request);

  const hasSession = request.cookies.get(SESSION_HINT_COOKIE)?.value === "1";

  // "/" has no page of its own: send people straight to where they belong.
  // (Redirecting from a page under the client-side (main) layout crashes the
  // router, so this happens here before anything renders.)
  if (pathname === "/") {
    return NextResponse.redirect(
      new URL(hasSession ? "/chats" : "/login", request.url),
    );
  }

  const isAuthRoute = AUTH_ROUTES.some((route) => pathname.startsWith(route));
  const isProtectedRoute = PROTECTED_ROUTES.some((route) =>
    pathname.startsWith(route),
  );

  // Already logged in → redirect away from auth pages
  if (isAuthRoute && hasSession) {
    return NextResponse.redirect(new URL("/chats", request.url));
  }

  // Not logged in → redirect protected routes to login
  if (isProtectedRoute && !hasSession) {
    const loginUrl = new URL("/login", request.url);
    loginUrl.searchParams.set("from", pathname);
    return NextResponse.redirect(loginUrl);
  }

  return pageWithCsp(request);
}

export const config = {
  matcher: [
    /*
     * Every API call, then all request paths EXCEPT:
     * - api (matched on its own, so a page rule can't drop it)
     * - _next/static (static files)
     * - _next/image (image optimization)
     * - favicon.ico
     * - public folder
     */
    "/api/:path*",
    "/((?!api|_next/static|_next/image|favicon.ico|public).*)",
  ],
};
