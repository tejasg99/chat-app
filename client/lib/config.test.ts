import { describe, expect, it } from "vitest";
import { resolveApiUrl, resolveLocalUrl } from "./config";

describe("resolveLocalUrl", () => {
  it("keeps the configured URL when the page is on localhost or not in a browser", () => {
    expect(resolveLocalUrl("http://localhost:5000", "localhost")).toBe("http://localhost:5000");
    expect(resolveLocalUrl("http://localhost:5000")).toBe("http://localhost:5000");
  });

  it("points a localhost socket at the page's host when opened from another device", () => {
    expect(resolveLocalUrl("http://localhost:5000", "192.168.1.10")).toBe("http://192.168.1.10:5000");
    expect(resolveLocalUrl("http://127.0.0.1:5000/", "192.168.1.10")).toBe("http://192.168.1.10:5000");
  });

  it("keeps the path of an API URL, and leaves relative URLs alone", () => {
    expect(resolveLocalUrl("http://localhost:5000/api", "192.168.1.10")).toBe("http://192.168.1.10:5000/api");
    expect(resolveLocalUrl("http://localhost:5000/api/", "192.168.1.10")).toBe("http://192.168.1.10:5000/api");
    expect(resolveLocalUrl("/api", "192.168.1.10")).toBe("/api");
  });

  it("never rewrites a real API host", () => {
    expect(resolveLocalUrl("https://api.chat.example", "chat.example")).toBe("https://api.chat.example");
  });
});

describe("resolveApiUrl", () => {
  it("sends a localhost API through the same-origin proxy when opened from another device", () => {
    expect(resolveApiUrl("http://localhost:5000/api", "192.168.1.10")).toBe("/api");
    expect(resolveApiUrl("http://localhost:5000/api/", "192.168.1.10")).toBe("/api");
  });

  it("leaves it alone on localhost, for relative URLs and for real hosts", () => {
    expect(resolveApiUrl("http://localhost:5000/api", "localhost")).toBe("http://localhost:5000/api");
    expect(resolveApiUrl("/api", "192.168.1.10")).toBe("/api");
    expect(resolveApiUrl("https://api.chat.example/api", "chat.example")).toBe("https://api.chat.example/api");
  });
});
