# Chat2vent - Real-Time Chat App

A production-ready real-time chat application built with an emphasis on design and premium user experience. This full-stack project features a responsive frontend and a robust, scalable backend.

---

## Table of Contents
- [Overview](#overview)
- [Tech Stack](#tech-stack)
  - [Frontend](#frontend)
  - [Backend](#backend)
- [Features](#features)
- [Directory Structure](#directory-structure)
- [Data Models](#data-models)
- [API Reference](#api-reference)
- [Socket.io Events](#socketio-events)
- [Getting Started](#getting-started)
- [Testing](#testing)
- [Deployment](#deployment)

---

## Overview
`Chat2vent` is a comprehensive real-time communication platform designed to offer seamless direct and group messaging experiences. It integrates secure authentication, real-time message syncing, optimistic UI updates, and a sophisticated design system to provide a premium user experience.

---

## Tech Stack

### Frontend
| Area             | Choice                   | Reason                                 |
| ---------------- | -----------------------  | -------------------------------------- |
| Framework        | Next.js 16 (App Router)  | SSR for auth pages, file-based routing |
| Language         | TypeScript               | End-to-end type safety                 |
| Styling          | Tailwind CSS v4 + Shadcn | Design token system, accessible components |
| State            | Zustand                  | Lightweight, zero-boilerplate global state |
| Server-State     | TanStack Query v5        | Caching, pagination, background refetch    |
| Forms            | React Hook Form + Zod    | Shared schemas with backend |
| RealTime         | socket.io-client         | Direct backend communication |
| HTTP             | Axios                    | Interceptors for silent token refresh |

### Backend
| Layer            | Technology                       |
| ---------------- | -------------------------------- |
| Runtime          | Node.js v20+                     |
| Framework        | Express.js v5                    |
| Language         | TypeScript v5                    |
| Database         | MongoDB + Mongoose               |
| Real-time        | Socket.io v4                     |
| Cache / Pub-Sub  | Redis (Upstash)                  |
| Auth             | JWT + Google OAuth 2.0           |
| Security         | Helmet, CORS, express-rate-limit |

---

## Features

> **Status:** work in progress. Items marked ⚠️ don't fully work yet; see [`PROJECT_PLAN.md`](PROJECT_PLAN.md) for the issue list and the milestone that fixes each one.

### Authentication & Profiles
- Email/password signup with Google OAuth support (Google is optional and switches off when its keys aren't set).
- Per-device sessions with rotating refresh tokens and reuse detection; sign out of one device or all of them; change password.
- Access token held in memory only and refreshed silently before it expires; the socket is handed each new token, so idle tabs keep working.
- Edit display names, upload avatars (needs Cloudinary), and see who's online. Presence counts every tab and device, ignores page reloads, and goes only to people you share a chat with.
- Block/unblock users and submit reports. A block stops messages and hides presence, receipts and photo changes.
- Privacy settings: who sees when you're online, who can message you or add you to groups, read receipts, typing, and being found by email.
- Message requests and group invites: strangers wait for your answer before they reach your chats.

### Real-Time Messaging & Chats
- Live send/receive using Socket.io for text, and images via REST multipart (needs Cloudinary) with upload progress.
- Reliable sending: messages show at once as pending, are confirmed by the server, and offer Retry if they fail. Nothing is duplicated or lost across a dropped connection, and missed messages are fetched on reconnect.
- Direct messages and multi-member group chats. New chats, added members and removals show up live for everyone involved.
- Random match: get paired with another online user who is also looking, in a new direct chat (both sides opt in; never across a block or with someone you already chat with).
- Every chat stays live, not just the open one: order, previews and server-counted unread badges. The unread total shows in the tab title, with optional browser notifications.
- Read receipts: sent, delivered and seen ticks; "Seen by N" in groups.
- Optimistic emoji reactions.
- Reply-to-message with inline preview banners.
- Typing indicators that clear themselves if the typist disconnects.
- Infinite scroll with preserved cursor positions.

### UI / UX Polish
- Dark/light modes. (A full UI redesign is planned in M6.)
- Skeleton loaders and contextual empty states.
- Error boundaries and custom 404 pages.
- Responsive layout bridging mobile single-column and desktop sidebar interfaces.

---

## Directory Structure

```text
Chat2vent/
├── client/                       # Frontend Next.js Application
│   ├── app/                      # App router (auth, main, globals.css)
│   ├── components/               # UI components (auth, chat, modals, skeletons)
│   ├── hooks/                    # Custom React hooks (socket, presence, etc.)
│   ├── lib/                      # Axios, Socket singleton, React Query setup
│   ├── stores/                   # Zustand stores
│   ├── types/                    # Shared typings
│   ├── validations/              # Zod schemas
│   └── proxy.ts                  # Route protection middleware
│
├── server/                       # Backend Express/Node.js Application
│   ├── config/                   # DB, Redis, Passport configs
│   ├── controllers/              # Request handlers
│   ├── middlewares/              # Auth, error, rate limiting
│   ├── models/                   # Mongoose DB schemas
│   ├── repositories/             # Database access layer
│   ├── routes/                   # API routes
│   ├── services/                 # Core business logic
│   ├── sockets/                  # Socket.io handlers
│   ├── types/                    # TypeScript interfaces
│   ├── utils/                    # Error, Response helpers, Logger
│   ├── validations/              # Request validation schemas
│   └── app.ts / server.ts        # App setup & entry points
└── README.md
```

---

## Data Models
*Key entities governing the application flow.*

- **User**: Stores authentication details, profile info (avatar, display name), and active status.
- **Chat**: Represents direct or group conversations, tracking participants, last message, and metadata.
- **Message**: Contains the payload (text/image), sender reference, chat reference, reactions, and the sender's `clientId` for idempotent sends.
- **ChatMemberState**: Per member and chat, how far they've read and received. Drives unread counts and read receipts.
- **Report**: Tracks user-submitted reports for moderation.

---

## API Reference

### Auth
| Method | Endpoint              | Description                |
| ------ | --------------------- | -------------------------- |
| POST   | `/api/auth/signup`    | Register a new account     |
| POST   | `/api/auth/login`     | Login (new device session) |
| POST   | `/api/auth/refresh-token` | Rotate refresh token, get access token |
| POST   | `/api/auth/logout`    | End this device's session  |
| POST   | `/api/auth/logout-all` | End all sessions          |
| GET    | `/api/auth/sessions`  | List signed-in devices     |
| POST   | `/api/auth/change-password` | Change password      |
| GET    | `/api/auth/google`    | Initiate Google OAuth flow |

Full list in [server/README.md](server/README.md).

### Users
| Method | Endpoint               | Description              |
| ------ | ---------------------- | ------------------------ |
| GET    | `/api/users/me`        | Get current user profile |
| PATCH  | `/api/users/me`        | Update profile           |
| POST   | `/api/users/block/:id` | Block a user             |

### Chats
| Method | Endpoint                         | Description              |
| ------ | -------------------------------- | ------------------------ |
| GET    | `/api/chats`                     | Get all chats            |
| POST   | `/api/chats/direct`              | Create/fetch direct chat |
| POST   | `/api/chats/group`               | Create group chat        |

### Messages
| Method | Endpoint                       | Description     |
| ------ | ------------------------------ | --------------- |
| GET    | `/api/chats/:id/messages`      | Fetch messages (paginated) |
| POST   | `/api/chats/:id/messages`      | Send message    |
| POST   | `/api/chats/:id/messages/image`| Send image      |
| DELETE | `/api/messages/:id`            | Soft delete     |

---

## Socket.io Events

### Client → Server
| Event | Payload | Description |
| --- | --- | --- |
| `message:send` | `{ chatId, content, replyTo?, clientId? }` + ack | Send a message. The ack returns the saved message or an error. Resending with the same `clientId` never duplicates. |
| `message:delete` | `{ messageId }` | Delete your message |
| `message:read` | `{ chatId }` | Mark the chat read up to its newest message |
| `message:react` | `{ messageId, emoji }` | Toggle a reaction |
| `typing:start` / `typing:stop` | `{ chatId }` | Typing indicator (repeat `start` every few seconds while typing) |
| `auth:refresh` | `token` + ack | Hand the live socket a refreshed access token |

Clients never join or leave rooms. On connect the server subscribes each socket to `user:<id>` and to every chat the user is in, and keeps that in sync when membership changes.

### Server → Client
| Event | Payload | Description |
| --- | --- | --- |
| `message:new` | message + `deliveredTo` | New message in any of your chats |
| `message:deleted` | `{ messageId, chatId }` | Message deleted |
| `message:reaction` | `{ messageId, chatId, reactions }` | Reactions changed |
| `chat:read` | `{ chatId, userId, at }` | A member read up to `at` (also clears your badge in other tabs) |
| `chat:delivered` | `{ chatId, userId, at }` | Messages up to `at` reached one of the member's devices |
| `chat:new` | chat | You were added to (or created) a chat |
| `chat:updated` | chat | Members, admins or avatar changed |
| `chat:removed` | `{ chatId }` | You're no longer in the chat |
| `invite:new` / `invite:removed` | invite / `{ chatId }` | You were asked into a group / the invite is gone |
| `user:hidden` | `{ userId }` | You can't see this person's presence any more |
| `user:privacy` | `{ privacy }` | Your privacy settings changed on another device |
| `presence:snapshot` | `{ online }` | Your online contacts, sent on every connect |
| `user:online` / `user:offline` | `{ userId, lastSeen? }` | A contact came online / went offline |
| `typing:start` / `typing:stop` | `{ chatId, userId, name? }` | Typing indicator |
| `auth:expired` | none | Sent before a socket with an expired token is dropped |
| `error` | `{ message }` | Error |

-------------- | ---------------------- | -------------- |
| `chat:join`      | `chatId`                 | Join room      |
| `chat:leave`     | `chatId`                 | Leave room     |
| `message:send`   | `{ chatId, content }`  | Send message   |
| `message:delete` | `{ messageId }`        | Delete message |
| `message:read`   | `{ chatId }`           | Mark read      |
| `message:react`  | `{ messageId, emoji }` | React          |
| `typing:start`   | `{ chatId }`           | Typing start   |
| `typing:stop`    | `{ chatId }`           | Typing stop    |

### Server → Client
| Event            | Payload         | Description     |
| ---------------- | --------------- | --------------- |
| `message:new`      | `IMessage`        | New message     |
| `message:deleted`  | `{ messageId }` | Deleted         |
| `message:read`     | `{ chatId }`    | Read receipt    |
| `message:reaction` | `{ messageId }` | Reaction update |
| `user:online`      | `{ userId }`    | Online          |
| `user:offline`     | `{ userId }`    | Offline         |
| `typing:start`     | `{ chatId }`    | Typing          |
| `typing:stop`      | `{ chatId }`    | Stop typing     |

---

## Getting Started

### Prerequisites
- Node.js 22+ (CI uses 24)
- Docker (for local MongoDB and Redis)
- Optional: a Google OAuth client and a Cloudinary account. Without them, Google sign-in and image uploads are switched off and everything else works.

### 1. Start MongoDB and Redis
```bash
docker compose up -d
```
This starts MongoDB on `localhost:27017` and Redis on `localhost:6379` (`docker compose down` stops them, `down -v` also wipes the data).

### 2. Configure and install
```bash
cd server
cp .env.example .env      # defaults point at the docker services
npm install

cd ../client
cp .env.example .env.local
npm install
```
Only `MONGODB_URI`, `REDIS_URL` and the two JWT secrets are required. Set the `GOOGLE_*` or `CLOUDINARY_*` values in `server/.env` to switch those features on. `GET /health` reports which optional features are active.

### 3. Run the dev servers
```bash
cd server && npm run dev   # http://localhost:5000
cd client && npm run dev   # http://localhost:3000
```

**On a phone:** with both dev servers running, open `http://<this machine's LAN IP>:3000` (Next prints it as "Network"). In development, Next allows this machine's LAN addresses for its dev scripts, the API and socket server accept them as origins, API calls go through the web app's same-origin `/api` proxy, and the socket connects to port 5000 on the page's host (allow it through your firewall if the phone can't connect). Allow more hosts with `DEV_ALLOWED_ORIGINS` in `client/.env.local` and `MOBILE_ORIGINS` in `server/.env`. Restart both servers after pulling this change.

---

## Testing

| Command | Where | What |
|---|---|---|
| `npm test` | `server/` | Vitest + supertest + Socket.io client. Mongo comes from `mongodb-memory-server` (downloaded on first run), Redis is `ioredis-mock`. Set `TEST_MONGODB_URI=mongodb://localhost:27017` to use the docker Mongo instead. |
| `npm run test:coverage` | `server/` | The same, with the coverage gate from `vitest.config.ts` (overall, and services at 85% of lines). |
| `npm test` | `client/` | Vitest + React Testing Library + MSW (jsdom). |
| `npm run test:coverage` | `client/` | The same, with the coverage gate for `stores/`, `hooks/` and `lib/`. |
| `npm run test:e2e` | `client/` | Playwright journeys (sign-up, DMs, replies and reactions, photos, groups, blocking, message requests, group invites, privacy settings, offline sends, profile, moderation). Needs `docker compose up -d`; starts its own API on :5100 and web app on :3100, so a dev session on 3000/5000 can keep running. Run `npx playwright install chromium` once first. |
| `npm run lint` / `npm run typecheck` | both | ESLint and `tsc --noEmit`. |

The E2E API runs with `NODE_ENV=test` (no HTTP rate limits), 20-second access tokens (so the silent refresh is exercised) and `UPLOAD_DRIVER=memory`, which keeps uploaded images in the API process instead of Cloudinary. The memory driver works for local development too, and the server refuses to start with it in production. E2E users get unique emails in the `chatapp_e2e` database, so runs never collide and nothing needs wiping.

CI (`.github/workflows/ci.yml`) runs on every push to `main` and every pull request: lint → typecheck → tests with coverage gates on both apps → client build, then the E2E journeys against Mongo and Redis service containers (only once the first two jobs pass). A failed E2E run uploads the Playwright report and traces. `.github/workflows/nightly.yml` runs the load smoke every night (and on demand) and keeps its output for 30 days.

---

## Deployment

The web app runs on Vercel, the API and Socket.io on Render (Docker, `render.yaml`), with MongoDB Atlas and Upstash Redis. [docs/deployment.md](docs/deployment.md) covers first-time setup, settings per environment, the release checklist (migrations and the staging smoke run), backups and scaling.

| Command | Where | What |
|---|---|---|
| `npm run build` / `npm start` | `server/` | Compiles to `dist/` and runs it with plain Node (what the Docker image does). |
| `npm run migrate:indexes[:prod]` | `server/` | Makes indexes match the schemas. Dry run unless `-- --apply`. |
| `npm run migrate:direct-keys[:prod]` | `server/` | Backfills DM keys from before Milestone 5. |
| `npm run migrate:avatars[:prod]` | `server/` | Clears avatars that point at other servers, from before Milestone 10. |
| `npm run migrate:photos[:prod]` | `server/` | Makes message photos from before Milestone 13 private in Cloudinary. |
| `npm run migrate:legacy-tokens[:prod]` | `server/` | Removes plaintext refresh tokens from before Milestone 2. |
| `npm run test:e2e:smoke` | `client/` | The `@smoke` journeys against `E2E_BASE_URL` (a deployed web app). |
