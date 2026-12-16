import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";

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

  return NextResponse.next();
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
     * - auth/success (Google OAuth callback landing)
     */
    "/api/:path*",
    "/((?!api|_next/static|_next/image|favicon.ico|public|auth/success).*)",
  ],
};
