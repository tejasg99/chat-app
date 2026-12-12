/**
 * Every <form> must post. Before React hydrates (slow phone, blocked dev
 * script), a submit is a plain browser submit, and the default GET puts every
 * field, passwords included, in the URL, the server log and the history.
 */
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { describe, expect, it } from "vitest";

const root = resolve(process.cwd());

function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return sources(path);
    return /\.tsx$/.test(name) && !/\.test\.tsx$/.test(name) ? [path] : [];
  });
}

describe("forms", () => {
  it('every <form> uses method="post"', () => {
    const forms = ["app", "components"]
      .flatMap((d) => sources(join(root, d)))
      .flatMap((file) =>
        (readFileSync(file, "utf8").match(/<form\b[^>]*>/g) ?? []).map((tag) => ({
          file: relative(root, file),
          tag,
        })),
      );

    expect(forms.length).toBeGreaterThan(0);
    expect(forms.filter((f) => !/method="post"/.test(f.tag))).toEqual([]);
  });
});
