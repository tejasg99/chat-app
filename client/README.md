# Chat2vent Web App

The Next.js 16 frontend of Chat2vent. This file covers what's specific to the client: configuration, routes, how it talks to the API, where state lives, encryption in the browser, the design system and tests.

For the feature overview, the API and socket events, local setup with Docker, and deployment, see the [root README](../README.md). The API itself is described in [server/README.md](../server/README.md).

> **Next.js 16 note.** Request handling lives in `proxy.ts`; this version has no `middleware.ts`. APIs differ from older Next.js versions, so check `node_modules/next/dist/docs/` before relying on memory (see [AGENTS.md](AGENTS.md)).

---

## Contents
- [Quick start](#quick-start)
- [Scripts](#scripts)
- [Configuration](#configuration)
- [Routes](#routes)
- [Talking to the API](#talking-to-the-api)
- [Sessions](#sessions)
- [Data and real-time](#data-and-real-time)
- [State](#state)
- [Encryption in the browser](#encryption-in-the-browser)
- [Security headers and CSP](#security-headers-and-csp)
- [Design system](#design-system)
- [Project structure](#project-structure)
- [Tests](#tests)

---

## Quick start

Needs Node.js 22.12+ and the API running on http://localhost:5000 (see the root README).

```bash
cp .env.example .env.local
npm install
npm run dev     # http://localhost:3000
```

---

## Scripts

| Script | What it does |
| --- | --- |
| `npm run dev` / `build` / `start` | Next.js dev server, production build, production server |
| `npm run lint` / `typecheck` | ESLint, `tsc --noEmit` |
| `npm test` / `test:watch` / `test:coverage` | Vitest, once, in watch mode, or with the coverage gate |
| `npm run test:e2e` | Playwright journeys (run `npx playwright install chromium` once first) |
| `npm run test:e2e:smoke` | Only the `@smoke` journeys, against `E2E_BASE_URL` |
| `npm run doodle` | Regenerates `public/doodle.svg`, the chat wallpaper tile. The output is the same every run for a given seed. |

---

## Configuration

From `.env.local` (copy [.env.example](.env.example)):

| Variable | Read | Notes |
| --- | --- | --- |
| `API_PROXY_TARGET` | build/start, server only | Where `/api/*` is proxied. Default `http://localhost:5000`; no `/api`, no trailing slash. |
| `NEXT_PUBLIC_SOCKET_URL` | build | The API host the socket connects to directly. Default `http://localhost:5000`. |
| `NEXT_PUBLIC_API_URL` | build | Leave unset to use the same-origin `/api` proxy. Set a full URL only to bypass it. |
| `WEB_PROXY_SECRET` | server only | Shared with the API. `proxy.ts` adds it to every `/api` request. Never rename it to `NEXT_PUBLIC_*`. |
| `CLOUDINARY_CLOUD_NAME` | build | The API's cloud; avatars load only from there (CSP `img-src`). `none` if uploads are off. |
| `CSP_REPORT_ONLY` | runtime | `true` sends the CSP as report-only, to try a changed policy on staging |
| `DEV_ALLOWED_ORIGINS` | dev | Extra hosts allowed to load dev scripts. This machine's LAN addresses are allowed automatically. |

**Vercel builds fail fast.** A production or preview build stops with a list of problems when:

- `API_PROXY_TARGET` or `NEXT_PUBLIC_SOCKET_URL` is missing, isn't `https://`, or points at localhost;
- `WEB_PROXY_SECRET` is shorter than 32 characters;
- `CLOUDINARY_CLOUD_NAME` is unset.

The checks are in `next.config.ts`.

---

## Routes

| Path | Group | What |
| --- | --- | --- |
| `/` | none | Redirected by `proxy.ts` to `/chats` or `/login` |
| `/login`, `/signup`, `/forgot-password` | `(auth)` | Signed-out pages. Signed-in visitors are sent to `/chats`. |
| `/verify-email`, `/reset-password` | `(account)` | Email links, which work signed in or out |
| `/auth/success` | none | Landing page after Google sign-in |
| `/chats`, `/chats/[chatId]` | `(main)` | Chat list and conversation |
| `/settings` | `(main)` | Profile, privacy, security, two-step, encryption, blocked users, your data, account deletion |
| `/admin/reports` | `(main)` | Moderation, for admins with two-step on |
| `/privacy` | none | Privacy page |

`(main)/layout.tsx` wraps everything in `<ProtectedRoute>`, which restores the session with a silent refresh. Once that succeeds, `useRealtime()` connects the socket.

---

## Talking to the API

- **REST is same-origin.** The browser calls `/api/*` on this app, and `next.config.ts` rewrites it to `API_PROXY_TARGET`. Auth cookies are therefore first-party, and `SameSite=Lax` works.
- **`proxy.ts` handles three things:**
  - On `/api/*`, it removes any `x-web-proxy-secret` the browser sent and adds the real one. The API refuses requests without it, so nobody can skip the web app and fake their IP for rate limits.
  - It routes pages on the non-secret `hasSession` cookie: `/` and the auth pages redirect, and protected pages (`/chats`, `/settings`, `/admin`) need it.
  - It builds a fresh CSP with a nonce for every page.
- **Axios** (`lib/axios.ts`) attaches the in-memory access token. On a 401 it waits for one shared refresh and retries the request.
- **The socket** (`lib/socket.ts`) connects directly to `NEXT_PUBLIC_SOCKET_URL`, WebSocket only, with an `auth` callback that reads the current token on every reconnect. When the token rotates, the live socket is handed the new one with `auth:refresh`. If the server refuses for too many connections, the tab retries by itself.
- **On a phone in development**, the socket uses port 5000 on the page's host, so `http://<LAN IP>:3000` works.

---

## Sessions

The session logic is in `lib/auth.ts`:

- **Tokens:** the refresh token is an httpOnly cookie scoped to `/api/auth`, and JavaScript never sees it. The access token lives only in memory (`authStore`).
- **On load:** `POST /api/auth/refresh-token` gets an access token. The app refreshes again shortly before it expires, and on any 401. Every caller shares one refresh that's already in flight.
- **Signing out** in one tab signs out the others (BroadcastChannel).
- **Clearing data:** on sign-out the server sends `Clear-Site-Data`, so the browser drops everything the site stored. `lib/deviceChoices.ts` puts back device-only choices such as the theme.
- **Email links** carry their token in the URL fragment (`/verify-email#token=…`), so it never reaches server logs or the Referer header. `lib/linkToken.ts` reads it and removes it from the address bar.

---

## Data and real-time

Server data lives in the **TanStack Query cache**, not in Zustand (`lib/chatCache.ts`):

| Key | Holds |
| --- | --- |
| `["chats"]` | Your chats, newest activity first |
| `["invites"]` | Group invites waiting for an answer |
| `["messages", chatId]` | Infinite query. `pages[0]` is the newest page, and each page lists messages newest first, as the API sends them. |

- **Shared updaters:** socket events (`hooks/useRealtime.ts`) and mutation results all go through the same pure updaters in `chatCache.ts`, so every path changes a chat or message the same way.
- **Races:** `lib/liveQuery.ts` stops a response that was already in flight from undoing a socket update. Updates that arrive during a request are applied again on top of its answer.
- **Reliable sending** (`lib/messaging.ts`):
  1. A message gets a `clientId` and shows at once as pending (`outboxStore`).
  2. The server's ack, or the `message:new` broadcast if that comes first, replaces it with the saved copy.
  3. With no answer in time, the message shows "Not sent · Retry". Retrying reuses the `clientId`, and the server ignores duplicates.
  4. Failed messages are retried on reconnect, and missed messages are fetched.
- **Disappearing messages** leave the screen on time, whether or not the server's `message:expired` has arrived yet.
- **Notifications:** `lib/notifications.ts` sends browser notifications for chats you aren't looking at, and shows the unread total in the tab title.

---

## State

Zustand stores hold client-only state:

| Store | Holds |
| --- | --- |
| `authStore` | Current user, in-memory access token, auth status |
| `chatStore` | Which chat is open (UI only) |
| `outboxStore` | Messages still sending, or failed |
| `draftStore` | Unsent text per chat, kept across chat switches and reloads |
| `presenceStore` | Online users, last seen, who's typing (fed only by socket events) |
| `uiStore` | The details panel (third pane): open, pinned |
| `deviceStore` | Device choices in localStorage that survive sign-out |
| `encryptionStore` | Whether this browser can read encrypted chats, and opened messages |
| `groupStore` | Encrypted groups as this device sees them: names, photos, signed member lists |

---

## Encryption in the browser

`lib/e2ee/` wraps Matrix's `@matrix-org/matrix-sdk-crypto-wasm` (Olm/Megolm). The rest of the app only uses `lib/encryption.ts` and `lib/groups.ts`. The design and its limits are in [docs/encryption.md](../docs/encryption.md).

| File | Role |
| --- | --- |
| `wasm.ts` | Loads the about 4.9 MB WebAssembly library lazily, only for signed-in users |
| `engine.ts` | One device's encryption: the library's state machine plus the server calls it needs (`transport.ts`, `httpTransport.ts`) |
| `service.ts` | The library's IndexedDB can't be shared between tabs, so one tab holds a lock and runs the engine. Other tabs ask it over a BroadcastChannel, and the next tab takes over when it closes. |
| `vault.ts` | Keeps the device between visits, wrapped by a non-extractable WebCrypto key |
| `recovery.ts` | The 12-word recovery phrase (`@scure/bip39`) and the keys derived from it |
| `roster.ts`, `groups.ts` | Signed member lists of encrypted groups |
| `payload.ts`, `photo.ts` | What a message says before encryption, and its commitment; photo preparation (resized on the device, since the server can't) |

`hooks/useReadable.ts` decrypts a message the first time it's shown. `hooks/useSafety.ts` gives the safety number two people can compare.

---

## Security headers and CSP

- **Every page gets:** HSTS, `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy: strict-origin-when-cross-origin`, and a `Permissions-Policy` that blocks camera, microphone and geolocation.
- **The CSP** (`lib/csp.ts`):
  - Scripts: a per-request nonce with `strict-dynamic`, plus `wasm-unsafe-eval` for the encryption library.
  - Connections: only this app, the socket host and the API.
  - Images: this app, your Cloudinary cloud, Google profile photos, and `blob:`/`data:` (photo previews, the two-step QR code).
  - No frames, objects or `<base>`.
  - `style-src` still allows inline styles, because React style attributes and the toast and scroll-lock libraries need them.
- **No `next/image` remote patterns:** message photos are private and come through `/api` unchanged.
- **Zod:** import `z` from `@/lib/zod`, never from `"zod"`. That module stops Zod from trying `new Function()`, which the CSP forbids. A lint rule enforces it.

---

## Design system

The tokens are in `app/globals.css`, and [DESIGN.md](DESIGN.md) explains them. If the two disagree, the CSS is right. In short:

- **Color:** neutral graphite surfaces in both themes, and one orange accent (`primary`, #c2410c). The accent is used only for your own bubbles, the main action, unread counts, the selected row and the focus ring.
- **No decoration:** no gradients, glows, coloured shadows or glass. Depth comes from surface steps and hairlines, plus one soft `.shadow-float` for dialogs and menus.
- **Type:** Inter for the interface, Manrope for headings and the wordmark. Body text is 15/22, and nothing is smaller than 12px. Weights are 400–600, sentence case everywhere.
- **Layout:** a 4px grid and three panes: the chat list (280px), the conversation (messages capped at `max-w-3xl`), and the details panel (320px). The panel sits inline at 1280px and wider, and opens as a sheet below that.
- **Read mark:** the pencil tick in `components/chat/ReadMark.tsx` is used for read receipts only.
- **Contrast:** `test/tokens.test.ts` checks every text and UI color pair for contrast in both themes. Run it after changing a token.

---

## Project structure

```text
client/
├── app/
│   ├── (auth)/              # login, signup, forgot-password
│   ├── (account)/           # verify-email, reset-password
│   ├── (main)/              # chats, settings, admin/reports (protected, connects the socket)
│   ├── auth/success/        # after Google sign-in
│   ├── privacy/
│   ├── layout.tsx           # Root layout: fonts, providers, CSP nonce
│   └── globals.css          # Tailwind v4 theme and design tokens
├── components/
│   ├── auth/                # Sign-in, sign-up, two-step, reset, verify
│   ├── chat/                # List, window, bubbles, input, details panel, encryption UI
│   ├── modals/              # New chat, new group, add members, random match, report
│   ├── settings/            # One component per settings section
│   ├── admin/               # Reports and moderation log
│   ├── user/                # Avatar, profile panel
│   ├── shared/, skeletons/, empty-states/
│   └── ui/                  # shadcn primitives
├── hooks/                   # useRealtime, useChats, useMessages, useTyping, useSafety…
├── lib/                     # API, socket, auth, cache, CSP, messaging
│   └── e2ee/                # Encryption (see above)
├── stores/                  # Zustand stores
├── types/, validations/     # Shared types and Zod schemas
├── e2e/                     # Playwright journeys
├── test/                    # Vitest setup, MSW handlers, fixtures, fake crypto server
├── scripts/                 # Doodle generator, icon source
└── proxy.ts                 # API secret header, page routing, CSP
```

---

## Tests

**Unit and component tests** (`npm test`):

- Vitest with jsdom and React Testing Library. Tests sit next to the code (`*.test.ts(x)`).
- MSW (`test/msw/`) stands in for the API. `fake-indexeddb` and `test/fakeCryptoServer.ts` let the real encryption library run in tests.
- Coverage gate: 80% of lines in `stores/` and `hooks/`, 68% in `lib/`.

**End-to-end** (`npm run test:e2e`, journeys in `e2e/`):

- **What it runs:** Playwright starts its own API on :5100 and web app on :3100, so a dev session on 3000/5000 keeps running. Locally the web app runs `next dev`; in CI it runs a production build. Both build into `.next-e2e`, so they don't clash with `.next`.
- **The API it starts:**
  - `NODE_ENV=test` and the `chatapp_e2e` database.
  - 20-second access tokens, so the silent refresh is exercised.
  - In-memory uploads and the console mail driver. Journeys read emails from `/api/test/mail`.
  - A shared `WEB_PROXY_SECRET`, so every journey also checks that `proxy.ts` passes it on.
- **Needs:** `docker compose up -d` for MongoDB and Redis.
- **LAN journey:** `lan.spec.ts` opens the app on this machine's LAN address, the way a phone would.
- **Against a deployed app:** `E2E_BASE_URL=https://… npm run test:e2e:smoke` runs only the `@smoke` journeys. They sign up a few throwaway `*@e2e.test` users.
