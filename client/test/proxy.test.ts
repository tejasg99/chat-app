import { afterEach, describe, expect, it, vi } from "vitest";
import { unstable_doesMiddlewareMatch } from "next/experimental/testing/server";
import { NextRequest } from "next/server";
import { config, proxy } from "@/proxy";

const HEADER = "x-web-proxy-secret";
/** Next hands changed request headers on as x-middleware-request-<name> */
const forwarded = (res: Response, name: string) => res.headers.get(`x-middleware-request-${name}`);

const call = (path: string, headers: Record<string, string> = {}) =>
  proxy(new NextRequest(`https://chat.example.com${path}`, { headers }));

afterEach(() => vi.unstubAllEnvs());

describe("API calls through the proxy (S15)", () => {
  it("carry the shared secret, and keep their other headers", () => {
    vi.stubEnv("WEB_PROXY_SECRET", "shared-secret");
    const res = call("/api/users/me", { authorization: "Bearer abc", cookie: "hasSession=1" });
    expect(forwarded(res, HEADER)).toBe("shared-secret");
    expect(forwarded(res, "authorization")).toBe("Bearer abc");
    expect(forwarded(res, "cookie")).toBe("hasSession=1");
  });

  it("never show the secret to the browser", () => {
    vi.stubEnv("WEB_PROXY_SECRET", "shared-secret");
    expect(call("/api/users/me").headers.get(HEADER)).toBeNull();
  });

  it("drop a value the browser made up", () => {
    vi.stubEnv("WEB_PROXY_SECRET", "");
    expect(forwarded(call("/api/users/me", { [HEADER]: "guess" }), HEADER)).toBeNull();
  });

  it("aren't redirected to sign-in when signed out", () => {
    expect(call("/api/auth/login").headers.get("location")).toBeNull();
  });

  it.each([
    ["/api/auth/login", true],
    ["/api/chats/1/messages/image", true],
    ["/chats", true],
    ["/auth/success", true],
    ["/_next/static/chunk.js", false],
  ])("runs for %s: %s", (url, expected) => {
    expect(unstable_doesMiddlewareMatch({ config, url })).toBe(expected);
  });
});

describe("page routing", () => {
  it("still sends signed-out visitors to sign in, and signed-in ones to their chats", () => {
    expect(call("/chats").headers.get("location")).toBe(
      "https://chat.example.com/login?from=%2Fchats",
    );
    expect(call("/", { cookie: "hasSession=1" }).headers.get("location")).toBe(
      "https://chat.example.com/chats",
    );
  });
});

describe("content security policy (S17)", () => {
  const nonceIn = (policy: string | null) => policy?.match(/'nonce-([^']+)'/)?.[1];

  it("goes to the browser, and to Next and the layout with the same nonce", () => {
    const res = call("/login");
    const nonce = nonceIn(res.headers.get("content-security-policy"));
    expect(nonce).toBeTruthy();
    expect(nonceIn(forwarded(res, "content-security-policy"))).toBe(nonce);
    expect(forwarded(res, "x-nonce")).toBe(nonce);
  });

  it("has a new nonce every time, never one the browser sent", () => {
    const seen = [1, 2].map(() => forwarded(call("/login", { "x-nonce": "guess" }), "x-nonce"));
    expect(new Set([...seen, "guess"]).size).toBe(3);
  });

  it("can be sent as report-only", () => {
    vi.stubEnv("CSP_REPORT_ONLY", "true");
    const res = call("/login");
    expect(res.headers.get("content-security-policy")).toBeNull();
    expect(res.headers.get("content-security-policy-report-only")).toContain("script-src");
    // Next still finds the nonce for its own scripts
    expect(forwarded(res, "content-security-policy")).toContain("'nonce-");
  });
});
