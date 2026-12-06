import { describe, it, expect, beforeEach } from "vitest";
import { http, HttpResponse } from "msw";
import { server } from "@/test/msw/server";
import { API } from "@/test/msw/handlers";
import api from "@/lib/axios";
import { useAuthStore } from "@/stores/authStore";
import { me } from "@/test/fixtures/messages";

describe("axios refresh on 401", () => {
  beforeEach(() => {
    useAuthStore.setState({ user: me, accessToken: "expired-token", status: "authenticated" });
  });

  it("refreshes once for parallel 401s and retries every request", async () => {
    let refreshCalls = 0;
    server.use(
      http.post(`${API}/auth/refresh-token`, () => {
        refreshCalls += 1;
        return HttpResponse.json({ data: { accessToken: "fresh-token", user: me } });
      }),
      http.get(`${API}/thing/:id`, ({ request, params }) =>
        request.headers.get("authorization") === "Bearer fresh-token"
          ? HttpResponse.json({ id: params.id })
          : new HttpResponse(null, { status: 401 }),
      ),
    );

    const results = await Promise.all([1, 2, 3].map((id) => api.get(`/thing/${id}`)));

    expect(results.map((r) => r.data.id)).toEqual(["1", "2", "3"]);
    expect(refreshCalls).toBe(1);
    expect(useAuthStore.getState().accessToken).toBe("fresh-token");
  });

  it("ends the session when the refresh is rejected", async () => {
    server.use(
      http.post(`${API}/auth/refresh-token`, () => new HttpResponse(null, { status: 401 })),
      http.get(`${API}/me`, () => new HttpResponse(null, { status: 401 })),
    );

    await expect(api.get("/me")).rejects.toBeTruthy();
    expect(useAuthStore.getState().status).toBe("unauthenticated");
    expect(useAuthStore.getState().accessToken).toBeNull();
  });

  it("keeps the session when the refresh fails on the network", async () => {
    server.use(
      http.post(`${API}/auth/refresh-token`, () => HttpResponse.error()),
      http.get(`${API}/me`, () => new HttpResponse(null, { status: 401 })),
    );

    await expect(api.get("/me")).rejects.toBeTruthy();
    expect(useAuthStore.getState().status).toBe("authenticated");
  });

  it("doesn't try to refresh after a failed login", async () => {
    let refreshCalls = 0;
    server.use(
      http.post(`${API}/auth/refresh-token`, () => {
        refreshCalls += 1;
        return HttpResponse.json({ data: { accessToken: "x", user: me } });
      }),
      http.post(`${API}/auth/login`, () => new HttpResponse(null, { status: 401 })),
    );

    await expect(api.post("/auth/login", {})).rejects.toBeTruthy();
    expect(refreshCalls).toBe(0);
  });

  it("sends the in-memory token as a Bearer header", async () => {
    let auth: string | null = null;
    server.use(
      http.get(`${API}/ping`, ({ request }) => {
        auth = request.headers.get("authorization");
        return HttpResponse.json({});
      }),
    );
    await api.get("/ping");
    expect(auth).toBe("Bearer expired-token");
  });
});
