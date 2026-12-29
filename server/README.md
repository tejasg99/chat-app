# Chat2vent API

The Express 5 + Socket.io backend of Chat2vent. This file covers what's specific to the server: configuration, request and response details, limits, internals and scripts.

For the feature overview, the list of endpoints and socket events, local setup with Docker, and deployment, see the [root README](../README.md). Hosting is in [docs/deployment.md](../docs/deployment.md), and the encryption design is in [docs/encryption.md](../docs/encryption.md).

---

## Contents
- [Quick start](#quick-start)
- [Scripts](#scripts)
- [Configuration](#configuration)
- [Architecture](#architecture)
- [Conventions](#conventions)
- [Authentication](#authentication)
- [Request details](#request-details)
- [Sockets](#sockets)
- [Limits](#limits)
- [Background work](#background-work)
- [Security notes](#security-notes)
- [Tests](#tests)

---

## Quick start

Needs Node.js 22.12+, and MongoDB and Redis (`docker compose up -d` from the repo root).

```bash
cp .env.example .env   # defaults work with the docker services
npm install
npm run dev            # http://localhost:5000, restarts on change (tsx watch)
```

`GET /health` returns 200 when MongoDB and Redis both answer, and 503 otherwise. It also lists which optional features (Google, uploads, mail) are on.

---

## Scripts

| Script | What it does |
| --- | --- |
| `npm run dev` | Runs `server.ts` with `tsx watch` |
| `npm run build` / `npm start` | Compiles to `dist/` (`tsconfig.build.json`) and runs it with Node |
| `npm run lint` / `lint:fix` / `format` | ESLint, ESLint with fixes, Prettier |
| `npm run typecheck` | `tsc --noEmit` |
| `npm test` / `test:watch` / `test:coverage` | Vitest, once, in watch mode, or with the coverage gate |
| `npm run seed:demo` | Creates demo users, a DM and a group through a running API. Against anything other than localhost it needs `SEED_DEMO_PASSWORD`. |
| `npm run load:smoke` | Load smoke: `--sockets 200 --rate 20 --seconds 30` by default. Add `--group 50` to use encrypted groups, `--url` to target another API, and `--cleanup` to remove the test users afterwards. Set `SOCKET_HANDSHAKES_PER_MINUTE=0` on the API first. |
| `npm run mail:test -- you@example.com` | Sends one email with the current mail settings |
| `npm run migrate:*` | One-off data migrations. Each has a `:prod` variant that runs the compiled script from `dist/`. See the root README. |

---

## Configuration

Settings come from `.env` (copy [.env.example](.env.example)), read and checked in `config/env.ts`. Only `MONGODB_URI`, `REDIS_URL` and `JWT_ACCESS_SECRET` are required.

| Variable | Default | Notes |
| --- | --- | --- |
| `NODE_ENV`, `PORT` | `development`, `5000` | |
| `MONGODB_URI` | required | |
| `REDIS_URL`, `REDIS_TOKEN` | required | Use the TCP URL (`rediss://` on Upstash): the Socket.io adapter needs pub/sub |
| `JWT_ACCESS_SECRET` | required | Signs access tokens. Refresh tokens are random and stored hashed, so they need no secret. |
| `JWT_ACCESS_EXPIRES_IN`, `JWT_REFRESH_EXPIRES_IN` | `15m`, `7d` | Access-token lifetime; how long an idle session lasts (each refresh extends it) |
| `CLIENT_URL` | `http://localhost:3000` | The web app's origin, for CORS, the socket handshake and email links |
| `CORS_ORIGINS`, `MOBILE_ORIGINS` | empty | More web origins, and native app origins, comma-separated |
| `WEB_PROXY_SECRET` | empty | When set, `/api` refuses requests that didn't come through the web app's proxy. Required in production. |
| `TRUST_PROXY`, `SOCKET_TRUST_PROXY` | `loopback` | Which proxies to trust for the client IP, for rate limits. Use a hop count behind a load balancer. |
| `SOCKET_HANDSHAKES_PER_MINUTE` | `120` | Socket connections per IP per minute. `0` turns the limit off. |
| `COOKIE_SECURE`, `COOKIE_SAMESITE` | on in production, `lax` | |
| `PRESENCE_GRACE_MS` | `5000` | How long someone with no open socket still shows online, so a reload doesn't flicker |
| `SWEEP_INTERVAL_MS` | `30000` | How often the sweeper runs. `0` turns it off. |
| `SHORT_TIMERS` | empty | `on` offers a 10-second disappearing timer, for E2E. Ignored in production. |
| `LOG_LEVEL`, `LOG_CLIENT_IP` | `debug` in development, `info` in production; off | pino level; add the client IP to request logs (to check `TRUST_PROXY`) |
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` | empty | Empty turns Google sign-in off (its routes return 503) |
| `GOOGLE_CALLBACK_URL` | `$CLIENT_URL/api/auth/google/callback` | Goes through the web app's proxy, so the cookie is first-party |
| `MOBILE_AUTH_REDIRECT` | `chat2vent://auth/success` | Deep link a native app receives after Google sign-in |
| `CLOUDINARY_*` | empty | Empty turns uploads off (upload routes return 503) |
| `UPLOAD_DRIVER` | empty | `memory` keeps uploads in the process, served from `/api/uploads/memory/:id`. Refused in production. |
| `MAIL_DRIVER` | `console` outside production | `console` logs emails; `mailjet` sends them (`MAILJET_API_KEY`, `MAILJET_API_SECRET`, `MAIL_FROM_EMAIL`, `MAIL_FROM_NAME`, `MAILJET_SANDBOX`) |
| `ENCRYPT_NEW_DMS`, `ENCRYPT_NEW_GROUPS` | on | `off`: new chats don't start encrypted by themselves |
| `PWNED_PASSWORDS_CHECK` | on | `off` skips the Have I Been Pwned check, for offline work |
| `TWO_FACTOR_ENCRYPTION_KEY` | derived from `JWT_ACCESS_SECRET` | Encrypts two-step secrets. Required in production, and never change it afterwards. |

**Production refuses unsafe settings.** With `NODE_ENV=production`, `utils/productionConfig.ts` stops the server at startup and lists every problem. It refuses:

- short or placeholder secrets;
- an `http://` or localhost `CLIENT_URL`;
- insecure cookies, or `COOKIE_SAMESITE=none` without secure cookies;
- `TRUST_PROXY=true`, or the socket handshake limit turned off;
- a missing `WEB_PROXY_SECRET`;
- the console mail driver;
- `PWNED_PASSWORDS_CHECK=off`;
- a missing `TWO_FACTOR_ENCRYPTION_KEY`.

[.env.production.example](.env.production.example) lists the production values.

---

## Architecture

```
HTTP   → app.ts middleware → routes → controllers → services → repositories → MongoDB
Socket → sockets/index.ts (handshake) → guard (validate + rate limit) → handlers → services
                                    ↘ Redis adapter: events reach sockets on every node
```

- **routes/** only wire middleware to controllers.
- **controllers/** parse input with Zod, call a service, and shape the response.
- **services/** hold the business logic and send realtime events (`sockets/realtime.ts`).
- **repositories/** are the only code that touches Mongoose.
- `createServer.ts` builds the HTTP server, Socket.io and the sweeper. `server.ts` starts it and shuts down cleanly.

Middleware order in `app.ts`:

1. Request id and request log
2. Helmet
3. CORS
4. Web-proxy secret check
5. JSON bodies: 100 KB, or 512 KB under `/api/crypto`. There is no urlencoded parser, which prevents login CSRF.
6. Cookies, then Passport
7. General rate limit
8. Routes, then the 404 and error handlers

---

## Conventions

**Responses** always use one envelope:

```json
{ "success": true, "statusCode": 200, "message": "…", "data": { } }
```

**Errors** use the same envelope with `success: false`:

- Validation failures return 422, with `data.errors` like `"field: message"`.
- A duplicate key returns 409. A file over the size limit returns 413.
- Some errors put a machine-readable code in `data.errors` for clients to act on:

| Code | Status | Meaning |
| --- | --- | --- |
| `reauth_required` | 403 | Confirm it's you (`POST /auth/reauth`, or Google again), then retry |
| `encryption_required` | 409 | Readable text, or an unencrypted change, sent to an encrypted chat (usually an old tab: reload) |
| `group_signature_required` | 409 | An encrypted group change without a signed `roster` |
| `roster_changed` | 409 | Someone else changed the group first: fetch the chat, sign again, retry |
| `reveal_required` | 400 | A report on an encrypted message needs its revealed text |

Routes that reach new people (`/chats/direct`, `/chats/group`, adding members, `/users/search`) return 403 until the email is verified.

**IDs** are MongoDB ObjectIds. Message `clientId`s are 8–64 characters of `[A-Za-z0-9_-]`.

---

## Authentication

- **Access token:** a JWT sent as `Authorization: Bearer <token>`. It carries its session id and stops working as soon as that session ends.
- **Refresh token:** random, stored as a SHA-256 hash, one per session (`sessions` collection). It rotates on every use. Replaying a rotated token after a 30-second grace (for multi-tab races) revokes the whole session.
- **Cookies:** the refresh token is an httpOnly cookie scoped to `/api/auth`. A non-secret `hasSession=1` cookie on `/` lets the web app route pages.
- **Native clients** send `X-Client-Type: mobile` to get the refresh token in the response body instead of a cookie. They send it back in the body as `{ refreshToken }`.
- **Two-step sign-in:** `POST /auth/login` returns a `challengeToken` instead of a session. Finish with `POST /auth/2fa/verify` and `{ challengeToken, code }` or `{ challengeToken, recoveryCode }`.
- **Google:** a CSRF `state` nonce is checked on the callback. An existing account is linked only when the Google email is verified. Native apps get a one-time code at `MOBILE_AUTH_REDIRECT`, and exchange it at `POST /auth/google/exchange` with `{ code, codeVerifier }` (PKCE).
- **Email links** (verification, reset) carry a single-use token in the URL fragment, posted back as `{ token }`.

---

## Request details

The parameters the root README's endpoint tables leave out.

| Endpoint | Body / query |
| --- | --- |
| `POST /auth/signup` | `{ name (2–50), email, password }` |
| `POST /auth/login` | `{ email, password, deviceId? }` |
| `POST /auth/change-password` | `{ currentPassword, newPassword }`. Signs out other devices. |
| `POST /auth/forgot-password` / `reset-password` | `{ email }` / `{ token, password }` |
| `POST /auth/2fa/enable`, `/2fa/disable` | `{ code }` (6 digits) |
| `POST /auth/reauth` | `{ password }` |
| `PATCH /users/me/privacy` | Any of `{ lastSeen, messages, groups }` (`everyone`, `contacts` or `nobody`), `{ readReceipts, typing, findableByEmail }` (booleans), `defaultTimer` |
| `DELETE /users/me` | `{ password, deleteMessages? }` |
| `GET /users/search` | `?q=` (2–254 characters) `&limit=` (≤ 20, default 10) |
| `GET /chats` | `?limit=` (≤ 100) `&before=<updatedAt>`. Omit both for the whole list. |
| `POST /chats/direct` | `{ targetUserId }` |
| `POST /chats/group` | `{ name, members[], hideHistory? }`, or `{ members[], encrypted: true }` (an encrypted group's name never reaches the server). 2–49 other members. |
| `PATCH /chats/:chatId` | `{ name?, hideHistory? }` (admins, unencrypted groups) |
| `POST /chats/:chatId/members` | `{ members[], roster? }` |
| `PUT /chats/:chatId/timer` | `{ seconds }`: `0`, `86400`, `604800` or `7776000` |
| `GET /chats/:chatId/messages` | `?cursor=<oldest id you have>&limit=` (≤ 50, default 30) |
| `POST /chats/:chatId/messages` | `{ content, replyTo?, clientId? }`, or `{ encrypted: { ciphertext, commitment }, clientId, epoch? }` in an encrypted chat |
| `POST /chats/:chatId/messages/image` | multipart `image` |
| `DELETE /messages/:messageId` | `?scope=me\|everyone` (default `everyone`: the sender, or a group admin) |
| `POST /messages/delete` | `{ messageIds[] (≤ 100, one chat), scope }` |
| `POST /messages/:messageId/reactions` | `{ emoji }`: exactly one emoji |
| `POST /reports` | `{ targetType: user\|message, targetId, reason, description? (≤ 500), reveal? }` |
| `GET /reports` | `?status&page&limit` (admin) |
| `PATCH /reports/:reportId` | `{ status: reviewed\|resolved\|dismissed, note? }` (admin) |

**Report reasons:** `spam`, `harassment`, `hate_speech`, `inappropriate_content`, `other`.

**Encrypted groups:** every membership or admin change carries `roster: { body, signature, profile? }`, the next member list signed by an admin's device. Leaving works without one. Message `epoch` is the number of the member list a message was encrypted for, and an older one is refused with `roster_changed`.

---

## Sockets

```js
import { io } from "socket.io-client";

const socket = io("http://localhost:5000", {
  transports: ["websocket"],             // the server accepts nothing else
  auth: (cb) => cb({ token: getAccessToken() }), // a function, so reconnects send the current token
});
socket.emit("auth:refresh", newAccessToken, ({ ok }) => {});
```

- **WebSocket only.** Long-polling would need sticky sessions across nodes.
- **Handshake errors:** `Token expired` (refresh and reconnect), `Invalid token`, `Session ended`, and connection-limit errors.
- **Token expiry:** a connected socket is sent `auth:expired` and dropped when its token expires, unless it sent a fresh one first with `auth:refresh`. Ending a session (logout, revocation, refresh-token reuse) disconnects its sockets.
- **Limits:** at most 10 open sockets per user (across nodes), `SOCKET_HANDSHAKES_PER_MINUTE` per IP, 64 KB per message.
- **Every event** goes through `sockets/guard.ts`: Zod validation (`validations/socket.validation.ts`), then the user's rate-limit bucket.
- **Errors:** events with an ack get `{ ok: false, error, code? }`. Events without one get an `error` event.
- **Rooms:** clients never join or leave rooms. On connect each socket joins `user:<id>` and every chat the user is in. `sockets/realtime.ts` keeps that in sync when membership changes.

---

## Limits

**Per-user token buckets** live in Redis (`services/rateLimit.service.ts`). If Redis is down, each node keeps them in memory instead. REST routes spend from the same bucket as the matching socket event, so sending over REST and over the socket share one limit.

| Action | Burst | Refill |
| --- | --- | --- |
| `message:send` / `message:react` / `message:read` | 20 / 20 / 30 | 2 / 3 / 5 per second |
| `message:edit`, `message:delete` | 10 | 1 per second |
| `typing:*` | 10 | 2 per second |
| `match:find` | 5 | 1 every 5 seconds |
| `chat:direct` / `chat:group` | 10 / 5 | 30 / 10 per hour |
| `chat:invite` (people added) | 150 | 150 per hour |
| `report:create` | 10 | 10 per hour |
| `upload:image` | 20 | 1 every 5 seconds |
| `crypto:setup` | 5 | 10 per hour |

**Per-IP limits** (express-rate-limit, stored in Redis):

| Limiter | Limit |
| --- | --- |
| General `/api` | 600 per minute signed in, 120 per minute otherwise |
| Login | 10 failed attempts per 15 minutes |
| Sign-up | 20 per hour |
| Sensitive (password, codes, reset) | 10 per 15 minutes |

Failed logins are also slowed per account: after a few failures each try waits 5 seconds, doubling up to 5 minutes. The account is never locked.

**Uploads:**

- At most 5 MB per file. Each person may upload 200 images or 250 MB a day.
- The image type is read from the file's bytes, and metadata (EXIF, GPS) is stripped before storage.
- Who may upload is checked before the body is read.

**Bodies:** a message is at most 5000 characters.

---

## Background work

`services/sweeper.service.ts` runs every `SWEEP_INTERVAL_MS` on one node at a time (a Redis lock). Each step is safe to repeat. It:

- deletes expired disappearing messages, their photos and the previews that pointed at them, and sends `message:expired`;
- retries photo deletions that failed at Cloudinary (`PhotoDeletion` queue);
- purges report evidence past its retention;
- removes encryption devices unused for 90 days.

---

## Security notes

- Passwords: bcrypt with 12 rounds, a Have I Been Pwned check on new passwords, and a dummy hash compared when the account doesn't exist, so timing gives nothing away.
- No account enumeration: sign-up, login and password reset answer the same way whether or not the email exists.
- Two-step secrets are encrypted at rest (`utils/secretBox.ts`). Admin routes refuse admins without two-step sign-in.
- Input is validated with Zod on every route and socket event. Operator objects such as `{ "$ne": null }` are refused by validation. Mongoose's `sanitizeFilter` is deliberately off, because it broke the app's own queries.
- Message photos are private in Cloudinary and served through short-lived signed links (`GET /api/photos/:messageId`).
- Encrypted messages carry a commitment (`services/franking.service.ts`), so a reported message can be proven to be what was sent.
- The moderation log is append-only: the model throws on update and delete.
- Unexpected errors return a plain "Internal server error" in production (the message only in development), are logged with the request id, and go to `utils/errorReporter.ts`.

---

## Tests

```bash
npm test                 # unit + integration
npm run test:coverage    # with the gate in vitest.config.ts
```

- `test/unit/`: pure functions (config, serializers, metadata stripping, origins, retention).
- `test/integration/`: the real app through supertest and socket.io-client: every route, socket auth and limits, realtime fan-out, encryption with the real WebAssembly library.
- `test/helpers/`: users and sessions, chats, sockets, images and encryption devices.
- MongoDB comes from `mongodb-memory-server` (`test/global-setup.ts`). Set `TEST_MONGODB_URI=mongodb://localhost:27017` to use the docker MongoDB instead. Redis is `ioredis-mock`. Cloudinary, Google and Mailjet are stubbed.
- Coverage gate: 85% statements, 72% branches, 90% functions, 88% lines overall, and 85% of lines in `services/`.
