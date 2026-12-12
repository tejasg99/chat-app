import { describe, expect, it } from "vitest";
import { buildAllowedOrigins } from "../../utils/origins.ts";

describe("buildAllowedOrigins", () => {
  const base = { clientUrl: "http://localhost:3000", extra: "", addresses: ["192.168.1.10"] };

  it("adds the web app's port on each LAN address in development", () => {
    expect(buildAllowedOrigins({ ...base, development: true })).toEqual([
      "http://localhost:3000",
      "http://192.168.1.10:3000",
    ]);
  });

  it("never adds LAN addresses outside development", () => {
    expect(buildAllowedOrigins({ ...base, development: false })).toEqual(["http://localhost:3000"]);
  });

  it("keeps MOBILE_ORIGINS, trimmed, without blanks or duplicates", () => {
    expect(
      buildAllowedOrigins({
        ...base,
        development: false,
        extra: " capacitor://localhost , ,http://localhost:3000",
      }),
    ).toEqual(["http://localhost:3000", "capacitor://localhost"]);
  });

  it("leaves the port off when CLIENT_URL has none", () => {
    expect(
      buildAllowedOrigins({ ...base, clientUrl: "https://chat.example", development: true }),
    ).toEqual(["https://chat.example", "https://192.168.1.10"]);
  });
});
