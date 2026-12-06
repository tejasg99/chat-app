import { http, HttpResponse } from "msw";
import { me } from "@/test/fixtures/messages";

export const API = "http://api.test/api";

// Default handlers shared by every test. Override per test with server.use(...).
export const handlers = [
  http.post(`${API}/auth/refresh-token`, () =>
    HttpResponse.json({
      success: true,
      statusCode: 200,
      message: "ok",
      data: { accessToken: "refreshed-token", user: me },
    }),
  ),
];
