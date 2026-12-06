import { describe, it, expect, beforeEach } from "vitest";
import { http, HttpResponse } from "msw";
import { server } from "@/test/msw/server";
import { API } from "@/test/msw/handlers";
import { useAuthStore } from "@/stores/authStore";
import { me } from "@/test/fixtures/messages";
import {
  bootstrapSession,
  endSession,
  refreshDelay,
  refreshSession,
  startSession,
  tokenExpiry,
} from "@/lib/auth";

const fakeJwt = (exp: number) =>
  `h.${btoa(JSON.stringify({ exp })).replace(/=+$/, "")}.sig`;

describe("session bootstrap", () => {
  beforeEach(() => {
    useAuthStore.setState({ user: null, accessToken: null, status: "idle" });
  });

  it("restores the session from the refresh cookie on page load", async () => {
    await bootstrapSession();
    const state = useAuthStore.getState();
    expect(state.status).toBe("authenticated");
    expect(state.accessToken).toBe("refreshed-token");
    expect(state.user?._id).toBe(me._id);
  });

  it("marks the visitor signed out when there is no session", async () => {
    server.use(
      http.post(`${API}/auth/refresh-token`, () => new HttpResponse(null, { status: 401 })),
    );
    await bootstrapSession();
    expect(useAuthStore.getState().status).toBe("unauthenticated");
  });

  it("shares one request between concurrent refreshes", async () => {
    let calls = 0;
    server.use(
      http.post(`${API}/auth/refresh-token`, () => {
        calls += 1;
        return HttpResponse.json({ data: { accessToken: "t", user: me } });
      }),
    );
    await Promise.all([refreshSession(), refreshSession(), refreshSession()]);
    expect(calls).toBe(1);
  });
});

describe("token storage", () => {
  it("never writes the access token to localStorage", () => {
    startSession("secret-access-token", me);
    const everything = Object.keys(localStorage)
      .map((k) => localStorage.getItem(k))
      .join("");
    expect(everything).not.toContain("secret-access-token");
  });

  it("endSession clears the token and the session hint cookie", () => {
    document.cookie = "hasSession=1; path=/";
    startSession("t", me);
    endSession({ broadcast: false });
    expect(useAuthStore.getState().accessToken).toBeNull();
    expect(useAuthStore.getState().status).toBe("unauthenticated");
    expect(document.cookie).not.toContain("hasSession=1");
  });
});

describe("refresh timing", () => {
  it("reads exp from a JWT", () => {
    expect(tokenExpiry(fakeJwt(1_000))).toBe(1_000_000);
    expect(tokenExpiry("not-a-jwt")).toBeNull();
  });

  it("refreshes a minute before a 15-minute token expires", () => {
    expect(refreshDelay(15 * 60_000, 0)).toBe(14 * 60_000);
  });

  it("refreshes short tokens at half-life and expired ones now", () => {
    expect(refreshDelay(60_000, 0)).toBe(30_000);
    expect(refreshDelay(0, 10)).toBe(0);
  });
});
