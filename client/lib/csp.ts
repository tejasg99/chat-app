import { resolveLocalUrl } from "./config";

/*
 * The Content Security Policy sent with every page (S17). proxy.ts makes a new
 * nonce per request; Next puts it on its own scripts, and app/layout.tsx on the
 * theme script. An injected <script> has no nonce, so the browser won't run it, and
 * connect-src leaves a script that did get in nowhere to send what it finds.
 */

interface CspOptions {
  nonce: string;
  /** Hostname the page was opened by: decides the socket host in development */
  hostname: string;
  /** NEXT_PUBLIC_SOCKET_URL */
  socketUrl: string;
  /** NEXT_PUBLIC_API_URL, when calls skip the same-origin /api proxy */
  apiUrl?: string;
  /** Our Cloudinary cloud. Without it any cloud is allowed, in development only */
  cloudName?: string;
  /** `next dev`: React needs eval for its error overlays */
  development: boolean;
}

/** Origin of an absolute URL, or nothing for a relative one ("/api") */
const originOf = (url: string | undefined): string[] => {
  if (!url || !URL.canParse(url)) return [];
  return [new URL(url).origin];
};

const cloudinarySource = (cloudName: string | undefined, development: boolean): string[] => {
  if (cloudName && cloudName !== "none") return [`https://res.cloudinary.com/${cloudName}/`];
  return !cloudName && development ? ["https://res.cloudinary.com"] : [];
};

export function buildCsp(options: CspOptions): string {
  const { nonce, hostname, development } = options;
  const socket = originOf(resolveLocalUrl(options.socketUrl, hostname));
  const directives: Record<string, string[]> = {
    "default-src": ["'self'"],
    // strict-dynamic: scripts Next loads itself are trusted because Next is
    "script-src": [
      "'self'",
      `'nonce-${nonce}'`,
      "'strict-dynamic'",
      // Compiling WebAssembly, for the encryption library (lib/e2ee). Not eval of scripts.
      "'wasm-unsafe-eval'",
      ...(development ? ["'unsafe-eval'"] : []),
    ],
    // Inline styles are needed: style attributes, and the toast and scroll-lock libraries
    "style-src": ["'self'", "'unsafe-inline'"],
    "img-src": [
      "'self'",
      "blob:", // previews of photos being sent
      "data:", // the two-step QR code
      ...cloudinarySource(options.cloudName, development),
      "https://*.googleusercontent.com", // Google profile photos
    ],
    "font-src": ["'self'"],
    "connect-src": [
      "'self'",
      ...socket.map((origin) => origin.replace(/^http/, "ws")),
      ...originOf(options.apiUrl && resolveLocalUrl(options.apiUrl, hostname)),
    ],
    "object-src": ["'none'"],
    "frame-src": ["'none'"],
    "base-uri": ["'none'"],
    "form-action": ["'self'"],
    "frame-ancestors": ["'none'"],
  };
  return Object.entries(directives)
    .map(([name, sources]) => `${name} ${[...new Set(sources)].join(" ")}`)
    .join("; ");
}
