import { describe, expect, it } from "vitest";
import { apiErrorMessage, UNREACHABLE_MESSAGE } from "./errors";

describe("apiErrorMessage", () => {
  it("uses the API's own message", () => {
    const err = { response: { status: 401, data: { message: "Invalid email or password" } } };
    expect(apiErrorMessage(err, "fallback")).toBe("Invalid email or password");
  });

  it("says the server is unreachable when nothing answered", () => {
    expect(apiErrorMessage({ code: "ECONNABORTED", message: "timeout" }, "fallback")).toBe(UNREACHABLE_MESSAGE);
    expect(apiErrorMessage(new Error("Network Error"), "fallback")).toBe(UNREACHABLE_MESSAGE);
  });

  it("says so too when the /api proxy fails without an API message", () => {
    expect(apiErrorMessage({ response: { status: 500, data: "Internal Server Error" } }, "fallback")).toBe(
      UNREACHABLE_MESSAGE,
    );
  });

  it("falls back for other errors without a message", () => {
    expect(apiErrorMessage({ response: { status: 404, data: {} } }, "fallback")).toBe("fallback");
  });
});
