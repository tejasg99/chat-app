import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * .env.example and .env.production.example are the list of settings a deploy
 * has to think about. Every variable the app reads must appear in both, so a
 * new setting can't ship without the docs that tell someone to set it.
 */
const root = join(import.meta.dirname, "..", "..");
const APP_DIRS = ["config", "utils", "middlewares", "services", "sockets", "controllers", "routes"];
const READ = [/\b(?:required|optional)\("([A-Z0-9_]+)"/g, /process\.env\.([A-Z0-9_]+)/g];

const stripComments = (source: string) =>
  source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");

const variablesReadByApp = (): string[] => {
  const names = new Set<string>();
  for (const dir of APP_DIRS) {
    for (const file of readdirSync(join(root, dir), { recursive: true, encoding: "utf8" })) {
      if (!file.endsWith(".ts")) continue;
      const source = stripComments(readFileSync(join(root, dir, file), "utf8"));
      for (const pattern of READ) for (const m of source.matchAll(pattern)) names.add(m[1]);
    }
  }
  return [...names].sort();
};

const variablesIn = (file: string): Set<string> =>
  new Set(
    readFileSync(join(root, file), "utf8")
      .split(/\r?\n/)
      .map((line) => line.match(/^([A-Z0-9_]+)=/)?.[1])
      .filter((name): name is string => Boolean(name)),
  );

describe.each([".env.example", ".env.production.example"])("%s", (file) => {
  it("lists every environment variable the server reads", () => {
    const listed = variablesIn(file);
    const read = variablesReadByApp();
    expect(read.length).toBeGreaterThan(15);
    expect(read.filter((name) => !listed.has(name))).toEqual([]);
  });
});
