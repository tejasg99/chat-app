import { describe, expect, it } from "vitest";
import { buildCsp } from "@/lib/csp";

const base = {
  nonce: "abc123",
  hostname: "chat.example.com",
  socketUrl: "https://api.example.com",
  cloudName: "ours",
  development: false,
};

/** One directive's sources */
const sources = (name: string, options: Partial<typeof base> & { apiUrl?: string } = {}) =>
  buildCsp({ ...base, ...options })
    .split("; ")
    .find((d) => d.startsWith(`${name} `))
    ?.split(" ")
    .slice(1);

describe("content security policy (S17)", () => {
  it("runs only scripts with this request's nonce, and what they load", () => {
    expect(sources("script-src")).toEqual([
      "'self'",
      "'nonce-abc123'",
      "'strict-dynamic'",
      "'wasm-unsafe-eval'", // WebAssembly only: eval() of scripts stays blocked
    ]);
  });

  it("allows eval in development only", () => {
    expect(sources("script-src", { development: true })).toContain("'unsafe-eval'");
  });

  it("connects to this site and the socket host, nowhere else", () => {
    expect(sources("connect-src")).toEqual(["'self'", "wss://api.example.com"]);
    expect(sources("connect-src", { apiUrl: "/api" })).toHaveLength(2);
    expect(sources("connect-src", { apiUrl: "https://rest.example.com/api" })).toContain(
      "https://rest.example.com",
    );
  });

  it("follows the page's host to a local socket server, as the client does", () => {
    const local = { socketUrl: "http://localhost:5000" };
    expect(sources("connect-src", { ...local, hostname: "192.168.1.10" })).toContain(
      "ws://192.168.1.10:5000",
    );
    expect(sources("connect-src", { ...local, hostname: "localhost" })).toContain(
      "ws://localhost:5000",
    );
  });

  it("loads images from our own Cloudinary cloud", () => {
    expect(sources("img-src")).toContain("https://res.cloudinary.com/ours/");
    for (const cloudName of ["", "none"]) {
      expect(sources("img-src", { cloudName })?.join()).not.toContain("cloudinary");
    }
    expect(sources("img-src", { cloudName: "", development: true })).toContain(
      "https://res.cloudinary.com",
    );
  });

  it("can't be framed, and can't load plugins or move the base URL", () => {
    for (const name of ["frame-ancestors", "object-src", "base-uri"]) {
      expect(sources(name)).toEqual(["'none'"]);
    }
  });
});
