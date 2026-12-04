import { describe, it, expect, beforeEach } from "vitest";
import { http, HttpResponse } from "msw";
import { server } from "@/test/msw/server";
import { API } from "@/test/msw/handlers";
import api from "@/lib/axios";
import { useAuthStore } from "@/stores/authStore";

describe("axios refresh queue", () => {
  beforeEach(() => {
    useAuthStore.setState({ user: null, accessToken: "expired-token", isAuthenticated: true });
  });

  it("refreshes once for parallel 401s and retries every request", async () => {
    let refreshCalls = 0;
    server.use(
      http.post(`${API}/auth/refresh-token`, () => {
        refreshCalls += 1;
        return HttpResponse.json({ data: { accessToken: "fresh-token" } });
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

  it("logs out when the refresh fails", async () => {
    server.use(
      http.post(`${API}/auth/refresh-token`, () => new HttpResponse(null, { status: 401 })),
      http.get(`${API}/me`, () => new HttpResponse(null, { status: 401 })),
    );

    await expect(api.get("/me")).rejects.toBeTruthy();
    expect(useAuthStore.getState().isAuthenticated).toBe(false);
    expect(useAuthStore.getState().accessToken).toBeNull();
  });
});
