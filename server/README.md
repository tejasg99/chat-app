# Real-Time Chat App — Backend

A production-ready real-time chat backend built with **Node.js**, **Express**, **TypeScript**, **MongoDB**, and **Socket.io**.

---

## 🚀 Tech Stack

| Layer            | Technology                       |
| ---------------- | -------------------------------- |
| Runtime          | Node.js v20+                     |
| Framework        | Express.js v5                    |
| Language         | TypeScript v5                    |
| Database         | MongoDB + Mongoose               |
| Real-time        | Socket.io v4                     |
| Cache / Pub-Sub  | Redis (Upstash)                  |
| Auth             | JWT + Google OAuth 2.0           |
| Validation       | Zod                              |
| Password hashing | bcrypt                           |
| Image uploads    | Cloudinary                       |
| Logging          | Pino + pino-pretty               |
| Security         | Helmet, CORS, express-rate-limit |

---

## 📁 Project Structure

```
server/
├── config/             # DB, Redis, Passport, env config
├── controllers/        # Request handlers (no business logic)
├── middlewares/        # Auth, error, rate limiter, upload
├── models/             # Mongoose schemas
├── repositories/       # Database access layer
├── routes/             # Express route definitions
├── services/           # Business logic layer
├── sockets/            # Socket.io server + event handlers
│   └── handlers/       # Presence, chat, reaction handlers
├── types/              # All TypeScript types and interfaces
├── utils/              # ApiError, ApiResponse, asyncHandler, logger, token
├── validations/        # Zod schemas
├── .env                # Environment variables
├── app.ts              # Express app setup
├── server.ts           # HTTP server entry point
└── tsconfig.json
```

---

## ⚙️ Getting Started

### 1. Install dependencies

```bash
npm install
```

### 2. Configure environment variables

```env
PORT=5000
NODE_ENV=development

MONGO_URI=mongodb://localhost:27017/chatapp

JWT_ACCESS_SECRET=your_access_secret
JWT_ACCESS_EXPIRES_IN=15m   # access-token lifetime
JWT_REFRESH_EXPIRES_IN=7d   # session idle lifetime (extended on every refresh)

GOOGLE_CLIENT_ID=your_google_client_id
GOOGLE_CLIENT_SECRET=your_google_client_secret
# Must go through the web app's /api proxy so the session cookie is first-party
GOOGLE_CALLBACK_URL=http://localhost:3000/api/auth/google/callback

CLIENT_URL=http://localhost:3000

REDIS_URL=rediss://your-upstash-url:6380
REDIS_TOKEN=your_upstash_token

CLOUDINARY_CLOUD_NAME=your_cloud_name
CLOUDINARY_API_KEY=your_api_key
CLOUDINARY_API_SECRET=your_api_secret
```

### 3. Run in development

```bash
npm run dev
```

### 4. Build for production

```bash
npm run build
npm start
```

---

## 🌐 API Reference

> Protected routes need `Authorization: Bearer <accessToken>`. Access tokens
> carry their session id and stop working as soon as that session ends.
> The web app calls the API same-origin through Next's `/api` rewrite.

### Base URL

```
http://localhost:5000/api
```

---

### 🔐 Auth

| Method | Endpoint                  | Auth | Body                             | Description                                          |
| ------ | ------------------------- | ---- | -------------------------------- | ---------------------------------------------------- |
| POST   | /auth/signup              | ❌    | `{ name, email, password }`      | Register; starts a session                           |
| POST   | /auth/login               | ❌    | `{ email, password }`            | Log in; starts a new session for this device         |
| POST   | /auth/refresh-token       | ❌    | *(cookie or `{ refreshToken }`)* | Rotate the refresh token, get an access token + user |
| POST   | /auth/logout              | ❌    | *(cookie, body or Bearer)*       | End this device's session                            |
| POST   | /auth/logout-all          | ✅    | —                                | End every session for the account                    |
| GET    | /auth/sessions            | ✅    | —                                | List signed-in devices (`current` marks this one)    |
| DELETE | /auth/sessions/:sessionId | ✅    | —                                | Sign out one device                                  |
| POST   | /auth/change-password     | ✅    | `{ currentPassword, newPassword }` | Change password; signs out other devices           |
| GET    | /auth/google              | ❌    | `?platform=mobile` optional      | Start Google OAuth                                   |
| GET    | /auth/google/callback     | ❌    | —                                | Google OAuth callback (checks `state`)               |
| POST   | /auth/google/exchange     | ❌    | `{ code }`                       | Mobile: trade the one-time code for tokens           |

Native clients send `X-Client-Type: mobile` to receive the refresh token in the
response body instead of a cookie.

---

### 👤 Users

| Method | Endpoint               | Auth | Body / Params                  | Description              |
| ------ | ---------------------- | ---- | ------------------------------ | ------------------------ |
| GET    | /users/me              | ✅    | —                              | Get current user profile |
| PATCH  | /users/me              | ✅    | `{ name?, avatar? }`           | Update profile           |
| POST   | /users/me/avatar       | ✅    | `multipart/form-data → avatar` | Upload avatar            |
| POST   | /users/block/:targetId | ✅    | —                              | Block a user             |
| DELETE | /users/block/:targetId | ✅    | —                              | Unblock a user           |
| PATCH  | /users/me/privacy      | ✅    | any of `{ lastSeen, messages, groups, readReceipts, typing, findableByEmail, defaultTimer }` | Who can see and reach you |
| GET    | /users/me/export       | ✅    | —                              | Download your data (JSON) |
| DELETE | /users/me              | ✅    | `{ password, deleteMessages? }` | Delete your account (optionally everything you sent) |

---

### 💬 Chats

| Method | Endpoint                         | Auth | Body / Params                  | Description              |
| ------ | -------------------------------- | ---- | ------------------------------ | ------------------------ |
| GET    | /chats                           | ✅    | —                              | Get all chats            |
| GET    | /chats/:chatId                   | ✅    | —                              | Get a single chat        |
| POST   | /chats/direct                    | ✅    | `{ targetUserId }`             | Create/fetch direct chat |
| POST   | /chats/group                     | ✅    | `{ name, members[], avatar? }` or `{ members[], encrypted: true }` | Create group chat |
| POST   | /chats/:chatId/members           | ✅    | `{ members[], roster? }`       | Add members              |
| POST   | /chats/:chatId/members/prepare   | ✅    | `{ members[] }`                | Before adding to an encrypted group: lets the admin fetch their public keys |
| DELETE | /chats/:chatId/members/:memberId | ✅    | `{ roster? }`                  | Remove member            |
| PUT, DELETE | /chats/:chatId/admins/:memberId | ✅ | `{ roster? }`                  | Make or unmake an admin  |
| GET    | /chats/:chatId/roster            | ✅    | `?since=<epoch>`               | Signed member lists of an encrypted group |
| POST   | /chats/:chatId/roster            | ✅    | `{ body, signature, profile? }` | Sign the member list (admins) |
| PUT    | /chats/:chatId/profile           | ✅    | `multipart/form-data` → `body`, `signature`, `profile`, `change` (name, photo), `photo` (keep, none, new), `file?` | Name and photo of an encrypted group |
| GET    | /chats/:chatId/photo             | ✅    | —                              | Its encrypted photo (members and people invited) |
| PATCH  | /chats/:chatId                   | ✅    | `{ name?, hideHistory? }`      | Change a group (admins)  |
| POST   | /chats/:chatId/accept            | ✅    | —                              | Accept a message request |
| DELETE | /chats/:chatId/request           | ✅    | —                              | Delete a message request |
| GET    | /chats/invites                   | ✅    | —                              | Your group invites       |
| POST   | /chats/:chatId/invite/accept     | ✅    | —                              | Join the group           |
| DELETE | /chats/:chatId/invite            | ✅    | —                              | Decline the invite       |
| POST   | /chats/:chatId/clear             | ✅    | —                              | Clear the history for you |
| DELETE | /chats/:chatId                   | ✅    | —                              | Delete a DM for you (back on the next message) |
| PUT    | /chats/:chatId/timer             | ✅    | `{ seconds }` (0, 86400, 604800, 7776000) | Disappearing messages |
| POST   | /chats/:chatId/encryption        | ✅    | `{ roster }` for a group       | Turn on encryption, for good (either person in a DM, an admin in a group) |

In an encrypted group, `roster` is the next member list, `{ body, signature, profile? }`, signed by the admin's device. Changes without one are refused with `group_signature_required` (leaving works without), and with `roster_changed` when someone else's change came first: fetch the chat, sign again, retry. `PATCH /chats/:chatId` and the avatar routes are refused there, since they'd tell the server the name or photo.

---

### ✉️ Messages

| Method | Endpoint                       | Auth | Body / Query                   | Description     |
| ------ | ------------------------------ | ---- | ------------------------------ | --------------- |
| GET    | /chats/:chatId/messages        | ✅    | `?cursor=<id>&limit=30`        | Fetch messages  |
| POST   | /chats/:chatId/messages        | ✅    | `{ content, type?, replyTo? }` | Send message    |
| POST   | /chats/:chatId/messages/image  | ✅    | `multipart/form-data → image`  | Send image      |
| POST   | /chats/:chatId/messages/encrypted-photo | ✅ | `multipart/form-data` → encrypted file, `ciphertext`, `commitment`, `clientId` | Send a photo in an encrypted chat |
| PATCH  | /chats/:chatId/messages/read   | ✅    | —                              | Mark as read    |
| DELETE | /messages/:messageId           | ✅    | `?scope=me\|everyone`          | Delete for you, or for everyone (sender or group admin) |
| POST   | /messages/delete               | ✅    | `{ messageIds[], scope }`      | Delete up to 100 of one chat |
| POST   | /messages/:messageId/reactions | ✅    | `{ emoji }`                    | Toggle reaction |
| GET    | /messages/:messageId/photo     | ✅    | —                              | New link for a photo |
| GET    | /photos/:messageId             | link  | signed query from the message  | The photo itself |

In an encrypted chat, sending and editing take `encrypted: { ciphertext, commitment }` instead of `content` (sending also needs `clientId`), and messages come back with `type: "encrypted"`. Readable text is refused there with `encryption_required`. Groups also take `epoch`, the number of the member list the message was encrypted for, and refuse an older one with `roster_changed`.

---

### 🔒 Encrypted chats

The server stores public keys and things it can't open. [docs/encryption.md](../docs/encryption.md) explains the design. Bodies are the JSON the encryption library makes.

| Method | Endpoint                | Description |
| ------ | ----------------------- | ----------- |
| POST   | /crypto/open            | Whether it's set up, and whether this device is known |
| POST   | /crypto/setup           | Set up or start over (needs a recent sign-in) |
| POST   | /crypto/recovery        | Change the recovery phrase (needs a recent sign-in) |
| POST   | /crypto/sync            | Waiting message keys, and whose devices changed |
| POST   | /crypto/keys/upload     | This device's public keys |
| POST   | /crypto/keys/query      | Public keys of you, people you chat with, and people you're about to add to a group |
| POST   | /crypto/keys/claim      | One-time keys, each handed out once |
| POST   | /crypto/keys/signatures | Sign a device of yours, or someone you verified |
| POST   | /crypto/to-device       | Send message keys to devices |
| PUT, GET | /crypto/backup        | Encrypted backup of message keys |
| PUT, GET | /crypto/spare         | The spare device (`/crypto/spare/events`: what it collected) |
| DELETE | /crypto/device          | Forget this device |

#### Message Pagination

```
First load  → GET /chats/:id/messages
Scroll up   → GET /chats/:id/messages?cursor=<nextCursor>
Realtime    → Socket.io
```

---

### 🚩 Reports

| Method | Endpoint           | Auth    | Body / Query                                     | Description      |
| ------ | ------------------ | ------- | ------------------------------------------------ | ---------------- |
| POST   | /reports           | ✅       | `{ targetType, targetId, reason, description? }` | Submit report    |
| GET    | /reports/mine      | ✅       | —                                                | Get your reports |
| GET    | /reports           | ✅ Admin | `?status&page&limit`                             | Get all reports  |
| PATCH  | /reports/:reportId | ✅ Admin | `{ status }`                                     | Update status    |

**Report reasons:** `spam`, `harassment`, `hate_speech`, `inappropriate_content`, `other`

**Report statuses:** `pending`, `reviewed`, `resolved`, `dismissed`

---

### ❤️ Health Check

| Method | Endpoint | Description           |
| ------ | -------- | --------------------- |
| GET    | /health  | Server + uptime check |

---

## 🔌 Socket.io Reference

### Connection

```js
import { io } from "socket.io-client";

const socket = io("http://localhost:5000", {
  // A function, so every reconnect sends the current token
  auth: (cb) => cb({ token: getAccessToken() }),
});
```

The handshake fails with `Token expired` (refresh and reconnect),
`Invalid token`, or `Session ended`. A connected socket is dropped (after an
`auth:expired` event) when its access token expires, unless the client sends a
fresh token first with `auth:refresh` (ack `{ ok }`). Ending a session
(logout, revocation, refresh-token reuse) disconnects its sockets.

```js
socket.emit("auth:refresh", newAccessToken, ({ ok }) => {});
```

### Events — Client → Server

| Event | Payload | Description |
| --- | --- | --- |
| `message:send` | `{ chatId, content, replyTo?, clientId? }` + ack | Send a message. The ack returns the saved message or an error. Resending with the same `clientId` never duplicates. In an encrypted chat, `encrypted` takes the place of `content`, and groups add `epoch`. |
| `message:delete` | `{ messageId, scope? }` | Delete for `me` or `everyone` (default) |
| `message:read` | `{ chatId }` | Mark the chat read up to its newest message |
| `message:react` | `{ messageId, emoji }` | Toggle a reaction |
| `typing:start` / `typing:stop` | `{ chatId }` | Typing indicator (repeat `start` every few seconds while typing) |
| `auth:refresh` | `token` + ack | Hand the live socket a refreshed access token |

Clients never join or leave rooms. On connect the server subscribes each socket to `user:<id>` and to every chat the user is in, and keeps that in sync when membership changes.

### Events — Server → Client

| Event | Payload | Description |
| --- | --- | --- |
| `message:new` | message + `deliveredTo` | New message in any of your chats |
| `message:deleted` | `{ messageId, chatId, removedByAdmin? }` | Message deleted for everyone |
| `message:hidden` | `{ chatId, messageIds }` | You deleted these for you (other devices) |
| `message:expired` | `{ chatId, messageIds }` | Disappearing messages ran out |
| `chat:cleared` | `{ chatId, at }` | You cleared the chat (other devices) |
| `message:reaction` | `{ messageId, chatId, reactions }` | Reactions changed |
| `chat:read` | `{ chatId, userId, at }` | A member read up to `at` (also clears your badge in other tabs) |
| `chat:delivered` | `{ chatId, userId, at }` | Messages up to `at` reached one of the member's devices |
| `chat:new` | chat | You were added to (or created) a chat |
| `chat:updated` | chat | Members, admins or avatar changed |
| `chat:removed` | `{ chatId, hidden? }` | You're no longer in the chat, or deleted it for you |
| `invite:new` / `invite:removed` | invite / `{ chatId }` | You were asked into a group / the invite is gone |
| `user:hidden` | `{ userId }` | You can't see this person's presence any more |
| `user:privacy` | `{ privacy }` | Your privacy settings changed on another device |
| `presence:snapshot` | `{ online }` | Your online contacts, sent on every connect |
| `user:online` / `user:offline` | `{ userId, lastSeen? }` | A contact came online / went offline |
| `typing:start` / `typing:stop` | `{ chatId, userId, name? }` | Typing indicator |
| `crypto:sync` | none | Keys are waiting, or someone's devices changed: call `/crypto/sync` |
| `auth:expired` | none | Sent before a socket with an expired token is dropped |
| `error` | `{ message }` | Error |

-------------- | ---------------------- | -------------- |
| chat:join      | chatId                 | Join room      |
| chat:leave     | chatId                 | Leave room     |
| message:send   | `{ chatId, content }`  | Send message   |
| message:delete | `{ messageId }`        | Delete message |
| message:read   | `{ chatId }`           | Mark read      |
| message:react  | `{ messageId, emoji }` | React          |
| typing:start   | `{ chatId }`           | Typing start   |
| typing:stop    | `{ chatId }`           | Typing stop    |

### Events — Server → Client

| Event            | Payload         | Description     |
| ---------------- | --------------- | --------------- |
| message:new      | IMessage        | New message     |
| message:deleted  | `{ messageId }` | Deleted         |
| message:read     | `{ chatId }`    | Read receipt    |
| message:reaction | `{ messageId }` | Reaction update |
| user:online      | `{ userId }`    | Online          |
| user:offline     | `{ userId }`    | Offline         |
| typing:start     | `{ chatId }`    | Typing          |
| typing:stop      | `{ chatId }`    | Stop typing     |
| error            | `{ message }`   | Error           |

---

## 🏗 Architecture

```
Request → Route → Middleware → Controller → Service → Repository → MongoDB
                                         ↓
                                      Socket.io → Redis pub/sub → All instances
                                         ↓
                                       Redis cache
```

---

## 🔐 Security Notes

* Passwords hashed with bcrypt (12 rounds)
* One session per device in the `sessions` collection; only a SHA-256 of each refresh token is stored
* Refresh tokens rotate on every use. Replaying a rotated token (after a 30s grace for multi-tab races) revokes the whole session
* Access tokens (15 min) are sent as Bearer headers and kept in memory by the web app, never in storage or cookies
* The refresh token is an httpOnly, SameSite=Lax cookie scoped to `/api/auth`; a non-secret `hasSession` cookie lets the web app route pages
* Google OAuth uses a CSRF `state` nonce, links existing accounts only for verified Google emails, and gives the mobile app a one-time code instead of tokens in the URL
* Failed logins are limited per account (a growing delay) and per IP, in Redis; the general API limit is per user when signed in (`TRUST_PROXY` must be right behind a proxy)
* Zod validation on all requests
* Helmet for secure headers
* Rate limiting enabled
* MongoDB query sanitization enabled

---

## 📜 Scripts

```bash
npm run dev
npm run build
npm start
npm run lint
npm run lint:fix
npm run format
```
