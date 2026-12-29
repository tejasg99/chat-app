# Chat2vent - Real-Time Chat App

A full-stack real-time messenger: direct and group chats, encrypted chats, live presence and receipts, privacy controls and moderation. The web app is Next.js; the API and Socket.io server are Express on Node.js, backed by MongoDB and Redis.

---

## Table of Contents
- [Tech Stack](#tech-stack)
- [Features](#features)
- [Directory Structure](#directory-structure)
- [Data Models](#data-models)
- [API Reference](#api-reference)
- [Socket.io Events](#socketio-events)
- [Getting Started](#getting-started)
- [Testing](#testing)
- [Deployment](#deployment)
- [Further Reading](#further-reading)

---

## Tech Stack

### Frontend (`client/`)
| Area         | Choice                                   |
| ------------ | ---------------------------------------- |
| Framework    | Next.js 16 (App Router, `proxy.ts`), React 19 |
| Language     | TypeScript                               |
| Styling      | Tailwind CSS v4 + shadcn (Radix UI)      |
| State        | Zustand                                  |
| Server state | TanStack Query v5                        |
| Forms        | React Hook Form + Zod                    |
| Real-time    | socket.io-client                         |
| HTTP         | Axios, through the app's same-origin `/api` proxy |
| Encryption   | `@matrix-org/matrix-sdk-crypto-wasm` (Olm/Megolm), `@scure/bip39` |

### Backend (`server/`)
| Layer           | Technology                                   |
| --------------- | -------------------------------------------- |
| Runtime         | Node.js 22.12+ (run with `tsx` in development) |
| Framework       | Express 5                                    |
| Language        | TypeScript 5                                 |
| Database        | MongoDB + Mongoose 9                         |
| Real-time       | Socket.io 4 with the Redis adapter           |
| Cache / Pub-Sub | Redis (ioredis; Upstash in production)       |
| Auth            | JWT access tokens, rotating refresh tokens, Google OAuth 2.0 (Passport), TOTP two-step sign-in |
| Uploads         | multer + Cloudinary (or an in-memory driver for development) |
| Email           | Mailjet (or a console driver for development) |
| Validation      | Zod                                          |
| Logging         | pino                                         |
| Security        | Helmet, CORS, express-rate-limit, per-user rate limits on REST and socket events |

The server is layered: routes → controllers → services → repositories.

---

## Features

### Accounts and sign-in
- Email/password sign-up and Google sign-in. Google is optional and switches off when its keys aren't set.
- Email verification, password reset and sign-in alerts by email. Starting chats and searching for people need a verified email.
- New passwords are checked against Have I Been Pwned. Failed logins are throttled, and responses don't reveal whether an account exists.
- Optional two-step sign-in (TOTP) with recovery codes. Sensitive actions ask you to confirm it's you again.
- Per-device sessions with rotating refresh tokens and reuse detection. You can list your devices, sign one out or sign out of all of them, and change your password.
- The access token lives in memory only and is refreshed silently. The live socket is handed each new token. Signing out in one tab signs out the others.
- Export your data, or delete your account.

### Messaging
- Text over Socket.io; photos over REST multipart, with upload progress. Photos are private and served through signed links.
- Reliable sending: messages show at once as pending, are confirmed by the server, and offer Retry if they fail. A `clientId` makes resends safe, and missed messages are fetched on reconnect.
- Replies, emoji reactions, editing your own messages.
- Delete for everyone or delete for me (several messages at once); clear a chat or delete it.
- Disappearing messages: a per-chat timer, with a background sweeper that removes expired messages and their photos.
- Read receipts (sent, delivered, seen; "Seen by N" in groups) and typing indicators.
- Every chat stays live, not just the open one: ordering, previews, server-counted unread badges, the unread total in the tab title, and optional browser notifications.
- Infinite scroll through history, with the scroll position kept.

### Chats and people
- Direct chats and groups with admins, members, name and photo. New chats, added members and removals show up live for everyone involved.
- Message requests and group invites: strangers wait for your answer before they reach your chats.
- Random match: get paired with another online user who is also looking, in a new direct chat. Never across a block, and never with someone you already chat with.
- Presence that counts every tab and device, ignores page reloads, and goes only to people you share a chat with.
- Privacy settings: who sees you online, who can message you or add you to groups, read receipts, typing, and being found by email.
- Blocking stops messages and hides presence, receipts and profile changes.

### Encrypted chats
- Direct chats and groups (up to 50 members) can be encrypted on the device with Olm/Megolm. New chats start encrypted when everyone has it set up.
- A 12-word recovery phrase unlocks new devices and the key backup. Devices are cross-signed, so the server can't add one of its own.
- Encrypted photos. Group member lists are signed by an admin's device.
- Built and tested, but not reviewed by anyone outside the project yet. The app says "encrypted chats", not "end-to-end encrypted". See [docs/encryption.md](docs/encryption.md).

### Safety and moderation
- Report users and messages. Reports keep evidence even if the message is later deleted.
- Admin page (`/admin/reports`): handle reports, ban and unban users, and see an append-only moderation log. Admins must have two-step sign-in turned on.
- Content Security Policy, upload quotas, and rate limits shared by REST and socket events.

### UI
- Dark and light themes, responsive layout from a phone-sized single column to a desktop sidebar with a details panel.
- Skeleton loaders, empty states, error boundaries and a custom 404 page.

---

## Directory Structure

```text
.
├── client/                     # Next.js web app
│   ├── app/                    # Routes: (auth), (account), (main)/chats, settings, admin
│   ├── components/             # UI: auth, chat, modals, settings, admin, ui (shadcn)
│   ├── hooks/                  # Socket, realtime, chats, messages, presence, typing…
│   ├── lib/                    # Axios, socket, auth, query client, CSP
│   │   └── e2ee/               # Encryption engine, recovery, vault, group rosters
│   ├── stores/                 # Zustand stores (auth, chats, outbox, encryption…)
│   ├── validations/            # Zod schemas
│   ├── e2e/                    # Playwright journeys
│   ├── test/                   # Vitest setup, MSW handlers, fixtures
│   └── proxy.ts                # Route protection and the /api proxy secret
│
├── server/                     # Express API + Socket.io
│   ├── config/                 # env, MongoDB, Redis, Passport
│   ├── routes/                 # REST routes
│   ├── controllers/            # Request handlers
│   ├── middlewares/            # Auth, admin, rate limits, uploads, origin checks
│   ├── services/               # Business logic
│   ├── repositories/           # Database access
│   ├── models/                 # Mongoose schemas
│   ├── sockets/                # Socket.io setup, guards and handlers
│   ├── validations/            # Zod schemas for REST and socket payloads
│   ├── scripts/                # Migrations, demo seed, load smoke, mail test
│   ├── test/                   # Unit and integration tests
│   ├── app.ts                  # Express app
│   └── server.ts               # Entry point
│
├── docs/                       # deployment.md, encryption.md
├── .github/workflows/          # CI, CodeQL, nightly load smoke, staging smoke
├── docker-compose.yml          # Local MongoDB and Redis
├── render.yaml                 # API deployment on Render
└── PROJECT_PLAN.md             # Milestones and the security audit
```

---

## Data Models

- **User**: credentials, profile (name, avatar), role, privacy settings, block list, two-step settings.
- **Session**: one per signed-in device, holding the hashed refresh token.
- **AuthToken**: single-use tokens for email verification and password reset.
- **Chat**: a direct chat or group, with members, admins, requests and invites, disappearing timer and encryption state.
- **Message**: text, photo or encrypted payload, sender, reply, reactions, and the sender's `clientId` for idempotent sends.
- **ChatMemberState**: per member and chat, how far they've read and received. Drives unread counts and receipts.
- **Crypto**: device keys, one-time keys, key backup and other encryption state.
- **GroupRoster**: the signed member list of an encrypted group.
- **Report**: user-submitted reports, with evidence.
- **ModerationLog**: append-only record of bans, report changes and reporter reveals.
- **PhotoDeletion**: queue of Cloudinary photos still to be deleted.

---

## API Reference

All routes are under `/api`. Everything except sign-in, sign-up, token refresh, verification, password reset and photo links needs an access token. `GET /health` (outside `/api`) reports MongoDB and Redis status and which optional features are on.

### Auth (`/api/auth`)
| Method | Endpoint | Description |
| --- | --- | --- |
| POST | `/signup` | Create an account |
| POST | `/login` | Sign in (new device session) |
| POST | `/2fa/verify` | Finish sign-in with a two-step code |
| POST | `/refresh-token` | Rotate the refresh token, get an access token |
| POST | `/logout` / `/logout-all` | End this session / every session |
| GET | `/sessions` | List signed-in devices |
| DELETE | `/sessions/:sessionId` | Sign out one device |
| POST | `/change-password` | Change password |
| POST | `/verify-email`, `/verify-email/resend` | Verify the email / resend the link |
| POST | `/forgot-password`, `/reset-password` | Password reset |
| GET | `/2fa` | Two-step status |
| POST | `/2fa/setup`, `/2fa/enable`, `/2fa/disable`, `/2fa/recovery-codes` | Manage two-step sign-in |
| POST | `/reauth` | Confirm it's you before a sensitive action |
| GET | `/google`, `/google/callback` | Google OAuth flow |
| POST | `/google/exchange` | Swap the one-time Google code for a session |

### Users (`/api/users`)
| Method | Endpoint | Description |
| --- | --- | --- |
| GET / PATCH / DELETE | `/me` | Your profile / update it / delete the account |
| PATCH | `/me/privacy` | Privacy settings |
| POST | `/me/avatar` | Upload an avatar |
| GET | `/me/blocked` | Blocked users |
| GET | `/me/export` | Export your data |
| GET | `/search` | Find people |
| GET | `/:userId` | A user's profile |
| POST / DELETE | `/block/:targetId` | Block / unblock |

### Chats (`/api/chats`)
| Method | Endpoint | Description |
| --- | --- | --- |
| GET | `/` | Your chats |
| GET | `/invites` | Group invites waiting for you |
| GET / PATCH / DELETE | `/:chatId` | A chat / rename a group / delete the chat |
| POST | `/direct`, `/group` | Start a direct chat / create a group |
| POST | `/:chatId/members`, `/:chatId/members/prepare` | Add members |
| DELETE | `/:chatId/members/:memberId` | Remove a member, or leave |
| PUT / DELETE | `/:chatId/admins/:memberId` | Make / unmake an admin |
| POST / DELETE | `/:chatId/accept`, `/:chatId/request` | Accept / decline a message request |
| POST / DELETE | `/:chatId/invite/accept`, `/:chatId/invite` | Accept / decline a group invite |
| POST | `/:chatId/clear` | Clear the chat for yourself |
| PUT | `/:chatId/timer` | Set the disappearing-message timer |
| POST | `/:chatId/encryption` | Turn on encryption |
| GET / POST | `/:chatId/roster` | Signed member list of an encrypted group |
| PATCH | `/:chatId/avatar` | Group photo |
| GET / PUT | `/:chatId/photo`, `/:chatId/profile` | Encrypted group name and photo |
| GET | `/:chatId/messages` | Messages (cursor-paginated) |
| POST | `/:chatId/messages` | Send a message |
| POST | `/:chatId/messages/image`, `/:chatId/messages/encrypted-photo` | Send a photo |
| PATCH | `/:chatId/messages/read` | Mark the chat read |

### Messages (`/api/messages`)
| Method | Endpoint | Description |
| --- | --- | --- |
| PATCH | `/:messageId` | Edit a message |
| DELETE | `/:messageId` | Delete a message |
| POST | `/delete` | Delete several messages (for everyone or for me) |
| POST | `/:messageId/reactions` | Toggle a reaction |
| GET | `/:messageId/photo` | Get a signed link to a photo |

`GET /api/photos/:messageId` serves the photo itself; the signed link is the check.

### Reports and admin
| Method | Endpoint | Description |
| --- | --- | --- |
| POST | `/api/reports` | Report a user or message |
| GET | `/api/reports/mine` | Your reports |
| GET | `/api/reports` | All reports (admin) |
| PATCH | `/api/reports/:reportId` | Change a report's status (admin) |
| POST | `/api/admin/reports/:reportId/reporter` | Reveal who reported (admin, reason required) |
| POST / DELETE | `/api/admin/users/:userId/ban` | Ban / unban (admin) |
| GET | `/api/admin/log` | Moderation log (admin) |

### Encryption (`/api/crypto`)
Key upload, query and claim, cross-signing signatures, to-device messages, key backup, the spare device and device removal: `/open`, `/setup`, `/recovery`, `/sync`, `/keys/upload`, `/keys/query`, `/keys/claim`, `/keys/signatures`, `/to-device`, `/backup`, `/spare`, `/spare/events`, `/device`. See [docs/encryption.md](docs/encryption.md).

---

## Socket.io Events

The socket connects directly to the API host with the access token in the handshake. Clients never join or leave rooms: on connect the server subscribes each socket to `user:<id>` and to every chat the user is in, and keeps that in sync when membership changes. Every event is validated and rate limited per user.

### Client → Server
| Event | Payload | Description |
| --- | --- | --- |
| `message:send` | `{ chatId, content?, encrypted?, replyTo?, clientId? }` + ack | Send a message. The ack returns the saved message or an error. Resending with the same `clientId` never duplicates. |
| `message:edit` | `{ messageId, content?, encrypted?, epoch? }` + ack | Edit your message |
| `message:delete` | `{ messageId, chatId, scope? }` | Delete for everyone or for me |
| `message:read` | `{ chatId }` | Mark the chat read up to its newest message |
| `message:react` | `{ messageId, chatId, emoji }` | Toggle a reaction |
| `typing:start` / `typing:stop` | `{ chatId }` | Typing indicator |
| `match:find` / `match:cancel` | ack | Ask for a random match / stop waiting |
| `auth:refresh` | `token` + ack | Hand the live socket a refreshed access token |

### Server → Client
| Event | Payload | Description |
| --- | --- | --- |
| `message:new` | message | New message in any of your chats |
| `message:updated` | message | A message was edited |
| `message:deleted` | `{ messageId, chatId, removedByAdmin? }` | Deleted for everyone |
| `message:hidden` | `{ chatId, messageIds }` | You deleted these for yourself (on any device) |
| `message:expired` | `{ chatId, messageIds }` | Disappearing timer ran out |
| `message:reaction` | `{ messageId, chatId, reactions }` | Reactions changed |
| `chat:read` / `chat:delivered` | `{ chatId, userId, at }` | A member read / received up to `at` |
| `chat:new` | chat | You were added to (or created) a chat |
| `chat:updated` | chat | Members, admins, name or photo changed |
| `chat:removed` | `{ chatId, hidden? }` | You're no longer in the chat |
| `chat:cleared` | `{ chatId, at }` | You cleared the chat (on any device) |
| `match:found` | `{ chat }` | Your random match is ready |
| `invite:new` / `invite:removed` | invite / `{ chatId }` | You were asked into a group / the invite is gone |
| `presence:snapshot` | `{ online }` | Your online contacts, sent on connect |
| `user:online` / `user:offline` | `{ userId }` / `{ userId, lastSeen }` | A contact came online / went offline |
| `user:hidden` | `{ userId }` | You can't see this person's presence any more |
| `user:privacy` | `{ privacy }` | Your privacy settings changed on another device |
| `user:blocks` | `{ blockedUsers }` | Your block list changed on another device |
| `typing:start` / `typing:stop` | `{ chatId, userId, name? }` | Typing indicator |
| `crypto:sync` | none | Something waits for your devices: call `POST /api/crypto/sync` |
| `auth:expired` | none | Sent before a socket with an expired token is dropped |
| `error` | `{ message }` | Error for an event sent without an ack |

---

## Getting Started

### Prerequisites
- Node.js 22.12+ (CI uses 24)
- Docker, for local MongoDB and Redis
- Optional: a Google OAuth client, a Cloudinary account and a Mailjet account. Without them Google sign-in and Cloudinary uploads are off, and emails are printed to the server log. Everything else works.

### 1. Start MongoDB and Redis
```bash
docker compose up -d
```
This starts MongoDB 7 on `localhost:27017` and Redis 7 on `localhost:6379`. `docker compose down` stops them; `down -v` also wipes the data.

### 2. Configure and install
```bash
cd server
cp .env.example .env      # defaults point at the docker services
npm install

cd ../client
cp .env.example .env.local
npm install
```
Only `MONGODB_URI`, `REDIS_URL` and `JWT_ACCESS_SECRET` are required. Fill in the `GOOGLE_*`, `CLOUDINARY_*` or `MAILJET_*` values in `server/.env` to switch those features on. For photos without Cloudinary, set `UPLOAD_DRIVER=memory`. With the default `MAIL_DRIVER=console`, verification and reset links appear in the server log.

### 3. Run the dev servers
```bash
cd server && npm run dev   # http://localhost:5000
cd client && npm run dev   # http://localhost:3000
```
Optionally, with the API running, `npm run seed:demo` in `server/` creates a few demo users with a direct chat and a group.

**On a phone:** with both dev servers running, open `http://<this machine's LAN IP>:3000` (Next prints it as "Network"). In development the web app and API accept this machine's LAN addresses, API calls go through the web app's `/api` proxy, and the socket connects to port 5000 on the page's host (allow it through your firewall if needed). Allow more hosts with `DEV_ALLOWED_ORIGINS` in `client/.env.local` and `MOBILE_ORIGINS` in `server/.env`.

---

## Testing

| Command | Where | What |
| --- | --- | --- |
| `npm test` | `server/` | Vitest unit and integration tests with supertest and socket.io-client. MongoDB comes from `mongodb-memory-server` (downloaded on first run), Redis is `ioredis-mock`. Set `TEST_MONGODB_URI=mongodb://localhost:27017` to use the docker MongoDB instead. |
| `npm run test:coverage` | `server/` | The same, with the coverage gate from `vitest.config.ts` (services at 85% of lines). |
| `npm test` | `client/` | Vitest + React Testing Library + MSW (jsdom). |
| `npm run test:coverage` | `client/` | The same, with the coverage gate for `stores/`, `hooks/` and `lib/`. |
| `npm run test:e2e` | `client/` | Playwright journeys: sign-up and account email, messaging, photos and profile, groups, encryption, privacy, safety, CSP and LAN access. Needs `docker compose up -d`; starts its own API on :5100 and web app on :3100, so a dev session can keep running. Run `npx playwright install chromium` once first. |
| `npm run load:smoke` | `server/` | Many sockets and a steady message rate against a running API; reports latencies. |
| `npm run lint` / `npm run typecheck` | both | ESLint and `tsc --noEmit`. |

The E2E API runs with `NODE_ENV=test` (no HTTP rate limits), 20-second access tokens (so the silent refresh is exercised), `UPLOAD_DRIVER=memory` and the console mail driver. E2E users get unique emails in the `chatapp_e2e` database, so runs never collide.

CI (`.github/workflows/ci.yml`) runs on every push to `main` and every pull request: dependency audit, lint, typecheck, tests with coverage gates and a build for both apps, a secret scan, then the E2E journeys against MongoDB and Redis service containers. CodeQL scans the code, `nightly.yml` runs the load smoke every night, and `staging-smoke.yml` runs the `@smoke` journeys against a deployed web app on demand.

---

## Deployment

The web app runs on Vercel and the API with Socket.io on Render (Docker, `render.yaml`), with MongoDB Atlas and Upstash Redis. [docs/deployment.md](docs/deployment.md) covers first-time setup, settings per environment, making an admin, the release checklist, backups and scaling.

| Command | Where | What |
| --- | --- | --- |
| `npm run build` / `npm start` | `server/` | Compiles to `dist/` and runs it with plain Node (what the Docker image does). |
| `npm run migrate:indexes[:prod]` | `server/` | Makes indexes match the schemas. Dry run unless `-- --apply`. |
| `npm run migrate:direct-keys[:prod]` | `server/` | Backfills direct-chat keys from before Milestone 5. |
| `npm run migrate:avatars[:prod]` | `server/` | Clears avatars that point at other servers, from before Milestone 10. |
| `npm run migrate:photos[:prod]` | `server/` | Makes message photos from before Milestone 13 private in Cloudinary. |
| `npm run migrate:legacy-tokens[:prod]` | `server/` | Removes plaintext refresh tokens from before Milestone 2. |
| `npm run mail:test -- you@example.com` | `server/` | Sends one test email with the current mail settings. |
| `npm run test:e2e:smoke` | `client/` | The `@smoke` journeys against `E2E_BASE_URL` (a deployed web app). |

---

## Further Reading

- [docs/deployment.md](docs/deployment.md): hosting, environment variables and the release checklist
- [docs/encryption.md](docs/encryption.md): how encrypted chats work and what they don't protect
- [PROJECT_PLAN.md](PROJECT_PLAN.md): milestones, known gaps and the security audit
- [client/DESIGN.md](client/DESIGN.md): the UI design system
