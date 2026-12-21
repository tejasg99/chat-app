import { z } from "zod";

/*
 * Zod tries `new Function()` to see whether it may compile its validators. Our
 * Content Security Policy forbids that (lib/csp.ts), and every try is reported as a
 * violation. This turns the try off. It has to run before the first schema is made,
 * so import `z` from here, never from "zod" (a lint rule checks).
 */
z.config({ jitless: true });

export { z };
