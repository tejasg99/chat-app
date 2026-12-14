# Chat2vent: Completion Plan

_Prepared 2026-12-04 from a full read of `server/` and `client/`, plus typecheck, lint and a production build of both apps._

This plan has three parts: **functionality** (Milestones 0–5), **UI redesign** (Milestone 6) and **testing** (set up in Milestone 0, extended at every milestone, finished in Milestone 7). Milestone 8 covers deployment, and Milestone 9 adds random matching. Each milestone ends with exit criteria so it can be built, checked and merged on its own.

---

## 1. Where the project stands today

### Stack
| Part | What's there |
|---|---|
| Server | Express 5, TypeScript (run with `tsx`), Mongoose 9, Socket.io 4 with Redis adapter (ioredis/Upstash), Passport (JWT + Google OAuth), Cloudinary uploads via multer, Zod, pino. Layered: routes → controllers → services → repositories. |
| Client | Next.js 16.2 (App Router, `proxy.ts` instead of `middleware.ts`), React 19, Tailwind v4 + shadcn (Radix), Zustand, TanStack Query v5, Axios with refresh queue, socket.io-client, react-hook-form + Zod. |
| Tests / CI | **None.** No test runner, no test files, no CI workflow. |

### Health check (run today)
| Check | Result |
|---|---|
| `server: tsc --noEmit` | **1 error**: `sockets/handlers/chat.handler.ts:92`, the read-receipt bug listed below |
| `client: tsc --noEmit` | clean |
| `client: next build` | passes |
| ESLint | server: 1 warning, client: 9 warnings (unused imports), no errors |

### Features that exist and roughly work
- Email/password signup and login, Google OAuth, logout
- Direct chats and group chats (create, add members, leave)
- Real-time text messages, typing indicators, reactions (optimistic), replies
- Image messages via REST + Cloudinary, avatar upload
- Cursor-paginated message history with infinite scroll
- Block/unblock, report user/message
- Dark mode, skeletons, empty states, error boundaries

### Features the README claims that don't actually work
- **Unread counts**: computed on the client from messages already loaded, so they are only right for chats you've opened in this session.
- **Real-time chat ordering**: only the open chat's socket room is joined (`ChatWindow.tsx` leaves the room when you navigate away), so other chats get no `message:new` events.
- **Read receipts**: the server handler fails (see below) and the client handler doesn't change anything. There is no "seen" UI.
- **"Someone added you" (`chat:new`)**: the client listens for it, but the server never emits it.

---

## 2. Issue inventory

Severity: 🔴 broken / crash · 🟠 wrong behaviour or security gap · 🟡 quality / tech debt.

### 2.1 Crashes and broken features
| # | Sev | Issue | Where |
|---|---|---|---|
| B1 | 🔴 | **Real-time replies crash the message list.** `createMessage` populates only `sender`, so `replyTo` arrives as an ID string over the socket. `MessageBubble` then reads `message.replyTo.sender.name`, which throws, and the ErrorBoundary takes over the chat. | `server/repositories/message.repository.ts:118`, `client/components/chat/MessageBubble.tsx` |
| B2 | 🔴 | **Image messages fail to render.** `next/image` is used without `width`/`height`/`fill`, which Next rejects at runtime. | `MessageBubble.tsx` (image branch) |
| B3 | 🔴 | **Uploading an avatar wipes the logged-in user.** The server returns `{ avatar, upload }`, but the client calls `setUser(data.data)` as if it were a full user. `_id`, `name` and the rest are lost. | `client/components/user/EditProfileModal.tsx`, `server/controllers/user.controller.ts` |
| B4 | 🔴 | **Read-receipt handler always throws.** `findMessagesByChat(chatId, 1, 50)` has the limit and cursor swapped, so `new ObjectId("50")` throws (this is the tsc error). The client's `message:read` handler is also a no-op: it never adds the reader's ID. | `server/sockets/handlers/chat.handler.ts:92`, `client/app/(main)/layout.tsx` |
| B5 | 🔴 | **Visiting `/` while logged in shows a blank page.** `app/page.tsx` (empty fragment) shadows the `(main)/page.tsx` redirect. | `client/app/page.tsx` |
| B6 | 🔴 | **Session drops after 15 minutes.** The `accessToken` cookie expires after 15 min. `proxy.ts` and `(auth)/layout.tsx` check that cookie, so the user gets sent to `/login` even though the refresh token is still valid. | `client/proxy.ts`, `client/app/(auth)/layout.tsx` |
| B7 | 🔴 | **Real-time stops after the access token expires.** The socket authenticates once with the cookie or token. On reconnect after expiry it gets "Invalid or expired token" and never refreshes. | `server/sockets/index.ts`, `client/lib/socket.ts` |
| B8 | 🔴 | **Google sign-in button is hardcoded** to `http://localhost:5000/api/auth/google`. | `LoginForm.tsx`, `SignupForm.tsx` |
| B9 | 🟠 | **The chat list doesn't update for other chats.** No per-user room, and only the open chat's room is joined. New messages in other chats don't reorder the list or bump unread counts. | `ChatWindow.tsx`, `server/sockets/*` |
| B10 | 🟠 | `chat:new` is never emitted, so new DMs, groups and added members don't appear for the other people until they reload. | `chat.service.ts` / `chat.controller.ts` |
| B11 | 🟠 | **Presence is wrong.** (a) One user with two tabs: closing either tab marks them offline. (b) Client logic `isOnline(id) \|\| user.isOnline` uses a stale snapshot, so offline users can show as online. (c) `user:online` and `user:offline` are sent to every connected user. | `presence.handler.ts`, `useOnlinePresence.ts`, `ChatListItem.tsx` |
| B12 | 🟠 | **Deleting messages is inconsistent.** Deleted messages are filtered out on fetch but shown as tombstones live. The REST `DELETE /messages/:id` doesn't broadcast. The chat's `lastMessage` preview isn't updated. | `message.repository.ts`, `message.controller.ts` |
| B13 | 🟠 | **Messages sent while offline or disconnected are lost silently.** No ack, no pending state, no retry. After a reconnect, missed messages are never fetched (`staleTime: Infinity`). | `MessageInput.tsx`, `useMessages.ts` |
| B14 | 🟠 | **An admin leaving a group can leave it with no admins.** Removed members' sockets stay in the room, so they keep receiving messages. | `chat.service.ts`, `chat.repository.ts` |
| B15 | 🟠 | **Login/signup return `id` instead of `_id`.** The client normalises this by hand. Responses aren't shaped consistently anywhere. | `auth.controller.ts`, `LoginForm.tsx` |
| B16 | 🟡 | Typing state is kept in two places (`presenceStore.typingUsers`, unused, and local state in `ChatWindow`). `setInitialPresence` is never called. | stores |
| B17 | 🟡 | `ChatList` is rendered separately by `/chats` and `/chats/[chatId]`, so it remounts and loses its search box and scroll position on every navigation. | `app/(main)/chats/*` |
| B18 | 🟡 | Theme is applied in `useEffect`, which flashes the wrong theme on load. Each `useTheme()` call has its own state. `next-themes` is installed but unused. | `hooks/useTheme.ts` |
| B19 | 🟡 | Image upload ignores the reply-in-progress. The group-avatar endpoint exists but has no UI (`updateChatAvatar` store action unused). | `MessageInput.tsx`, `ChatHeader.tsx` |

### 2.2 Security and privacy
| # | Sev | Issue |
|---|---|---|
| S1 | 🟠 | `GET /users/:userId` returns the full user document (email, `blockedUsers`, `role`, `googleId`) for **any** user. Group member lists also show every member's email. |
| S2 | 🟠 | Clients can send `type: "system"` or `"image"` messages over the socket and REST, so a user can fake system notices or image URLs. |
| S3 | 🟠 | Socket payloads have no validation and no rate limiting. A typing or reaction flood reaches the DB. |
| S4 | 🟠 | Blocking isn't enforced: blocked users can still DM you or start a new DM. Search hides people *you* blocked but not people who blocked *you*. |
| S5 | 🟠 | Only one refresh token per user, stored in plaintext. Logging in on a second device logs out the first. No rotation reuse detection. |
| S6 | 🟠 | The access token is persisted in `localStorage` (`authStore` persist), which XSS can read. It's also duplicated in a cookie. |
| S7 | 🟠 | Mobile Google OAuth puts both tokens in the deep-link URL. The `state` parameter is used for platform, not for CSRF protection. The Google profile's `email_verified` isn't checked before linking to an existing account. |
| S8 | 🟡 | Direct-chat uniqueness isn't enforced by an index (the comment says it is), so a race can create duplicate DMs. |
| S9 | 🟡 | The general rate limit (60 req/min/IP on all `/api`) is low for a chat UI. The auth limiter also counts successful logins. |
| S10 | 🟡 | `isBlocked` (account ban) and the admin report endpoints exist but nothing sets a ban and there's no admin UI. Report `refPath` values (`user`/`message`) don't match model names (`User`/`Message`). |

### 2.3 Developer experience and ops
- Every env var is required at boot, including Google and Cloudinary, so the server can't start locally without third-party accounts. No `client/.env.example`.
- No local Mongo/Redis setup (no docker-compose).
- Graceful shutdown doesn't close Mongo, the Socket.io server or the pub/sub Redis clients.
- Stale planning docs: `task.md` and `implementation_plan.md` (untracked, say Phases 3–7 aren't done), `client/FrontendPlan.md`. The README overstates features.
- `native_app_plan.md` exists. The native app is **out of scope** for this plan, but M2 and M3 keep the mobile auth paths working.

---

## 3. Milestones

Sizes: **S** ≈ a session, **M** ≈ 2–3 sessions, **L** ≈ 4+ sessions.

### Milestone 0: Baseline and test harness (S)
**Goal:** anyone can clone, run and test the project locally. Every later milestone ships with tests.

- `docker-compose.yml` with MongoDB and Redis for local dev and tests.
- `config/env.ts`: only Mongo, JWT and Redis are required. Google OAuth and Cloudinary become optional features that switch off cleanly when unset. Add `client/.env.example`.
- Server test stack: **Vitest + supertest + mongodb-memory-server**. Redis comes from docker, or `ioredis-mock` for unit tests. Split `server.ts` so tests can build `app` and the `io` server without listening on a port.
- Client test stack: **Vitest + React Testing Library + MSW**. **Playwright** for E2E.
- GitHub Actions CI: lint → typecheck → unit/integration → build (E2E added in M7).
- Fix the server tsc error (comes free with B4) and the lint warnings.
- Delete or archive `task.md`, `implementation_plan.md` and `client/FrontendPlan.md`. Mark the README features that don't work yet.

**Exit:** `docker compose up` + `npm run dev` in both apps works with no third-party keys. `npm test` runs in both apps. CI is green.

### Milestone 1: Fix crashes and broken basics (M)
**Goal:** every existing feature works end to end without errors.

- **B1** Populate `sender` and `replyTo` (including `replyTo.sender` name) on create, the same way as on fetch. Add one `populateMessage()` helper used by every path.
- **B2** Render image messages with explicit dimensions, or `fill` in a sized box. Store `width`/`height` from Cloudinary on the message. Click to open a lightbox.
- **B3** Return the updated public user from `POST /users/me/avatar`, and have the client merge it rather than replace the user.
- **B4** Fix read receipts on the server (mark read and return the affected IDs in one query). The client adds `userId` to `readBy` for those messages.
- **B5** Delete `app/page.tsx` so the `(main)` redirect handles `/`.
- **B8** Build the Google URL from `NEXT_PUBLIC_API_URL`.
- **B12** Keep deleted messages as tombstones on fetch, with content cleared on the server. Broadcast `message:deleted` from both the socket and REST paths. Update `lastMessage` if the deleted message was the latest.
- **B15** Add server-side DTO serializers (`toPublicUser`, `toSelfUser`, `toMessageDTO`, `toChatDTO`) with consistent `_id` fields. Remove the client normalisation hacks.
- **B17** Move `ChatList` into a shared `chats/layout.tsx` so it stays mounted. Mobile shows list *or* conversation.
- **B19** Pass `replyTo` with image uploads.

**Tests:** repository and service unit tests for message create/fetch/delete/read. Component tests for `MessageBubble` (text, image, reply, deleted, system). Regression tests for B1–B5.
**Exit:** no ErrorBoundary screens in a manual two-user session covering text, image, reply, react, delete and avatar change.

### Milestone 2: Authentication and sessions (M)
**Goal:** users stay signed in reliably across tabs, devices and token expiry, and tokens aren't exposed to scripts.

- **Topology decision (needed now, affects M8):** serve the API same-site with the web app. Recommended: Next `rewrites` proxy `/api/*` to the backend so cookies are first-party. The socket connects directly to the API host with a token in the handshake.
- **Sessions collection:** one hashed refresh token per device/session, rotated on every refresh, with reuse detection that revokes the whole session family. Logout ends only the current session, plus an optional "log out everywhere".
- Access token lives **in memory only** (drop the `persist`). On app load, call `/auth/refresh-token` silently to get one.
- `proxy.ts` and `(auth)/layout.tsx` check for the **refresh-token cookie** (the long-lived session signal), not the access token (**B6**).
- Socket: `auth: (cb) => cb({ token: getAccessToken() })`. On a `connect_error` about expiry, refresh and reconnect (**B7**). Server: re-check expiry on long-lived sockets, or disconnect them when the token expires.
- Google OAuth: a real `state` (CSRF nonce) carrying the platform. Check `email_verified` before linking. Mobile gets a one-time code instead of tokens in the URL, which the app exchanges via POST (**S7**).
- Tune rate limits (**S9**): login limiter counts failures per IP+email. Raise the general API limit and key it per user when authenticated.
- Optional, small: password reset by email, and "change password" for email accounts. Without these, account recovery isn't possible.

**Tests:** integration tests for signup, login, refresh rotation, reuse detection, logout and multi-session. Axios interceptor unit tests (parallel 401s → one refresh). Socket auth tests (expired token rejected, refreshed token accepted).
**Exit:** a tab left idle for over 15 minutes keeps working. Two devices stay logged in at once. No token in `localStorage`.

### Milestone 3: Real-time architecture (L)
**Goal:** the app behaves like a real messenger: every chat updates live, counts are correct, nothing is lost.

- **User rooms:** on connect, join `user:<id>` and every chat room the user belongs to (**B9**). Opening a chat no longer joins or leaves rooms. Membership changes join/leave sockets on the server, across nodes via the adapter (`io.in(user:<id>).socketsJoin(...)`) (**B14**, second half).
- **`chat:new` / `chat:updated` / `chat:removed`** events sent to user rooms on create, add/remove member, rename and avatar change (**B10**).
- **Server-side unread counts:** store `lastReadAt` (or `lastReadMessageId`) per member, and return `unreadCount` with `GET /chats`. Live updates: increment on `message:new` for chats that aren't open, reset on read.
- **Read receipts UI:** DMs show sent → delivered → seen. Groups show "Seen by N" with a popover listing who.
- **Reliable send:** client creates a `clientId` and shows the message immediately as *pending*. The server acks with the saved message and the client replaces it, matched by `clientId`, with no duplicates. Failures show *Retry*. Image uploads show progress.
- **Reconnect resync:** on reconnect, refetch the chat list and fetch messages after the newest one held for each loaded chat. Remove `staleTime: Infinity`.
- **Presence done right (B11):** count connections per user in Redis (`HINCRBY`), with offline only when the count reaches 0, plus a short grace period for reloads. Send presence only to users who share a chat with you. On connect, send a presence snapshot for your contacts (use `setInitialPresence`). The client uses socket presence only, with `lastSeen` as the fallback.
- **State consolidation:** decide where truth lives. Recommended: TanStack Query cache for server data (chats, messages via `useInfiniteQuery`), with socket events writing into the query cache. Zustand only for UI and ephemeral state (typing, active chat, drafts). This removes the duplicated store/query hydration (**B16**).
- Browser notifications (with permission prompt) and an unread count in the tab title for messages in chats that aren't focused.

**Tests:** socket integration tests with two or three `socket.io-client` instances against a test server (delivery to non-open chats, `chat:new` on group create, unread counts, presence with multiple tabs, ack/dedupe, resync after a forced disconnect). Client tests for query-cache updaters.
**Exit:** with three users in two browsers, every chat's order, preview, unread badge, presence and receipts update live. Killing the network for 30 seconds and restoring it loses nothing.

**Built (2026-12-07), with these choices:**
- Unread counts and receipts both come from a per-member read state (`ChatMemberState`: `lastReadAt`, `lastDeliveredAt`), not per-message `readBy`. Reading a chat is one small write; receipt events carry a time, not message ids. `readBy` is kept only to count unread in chats from before this change.
- Reconnect resync refetches the chat list and the open conversation (other cached conversations refetch when reopened) instead of a "messages after X" endpoint. This also catches deletions and reactions missed while offline.
- Presence tracks each socket as an expiring Redis entry refreshed by a heartbeat, so a crashed or restarted node can't leave users "online" forever.
- Fixed in passing: the new-group modal posted `memberIds` instead of `members`, so creating a group from the UI always failed.

### Milestone 4: Feature completion (M)
**Goal:** close the functional gaps a user would hit in normal use.

- **Group management:** rename the group, change the group avatar (endpoint exists, needs UI), remove a member (admin), promote/demote admin, and automatic promotion when the last admin leaves (**B14**). System messages for joined, left, removed, renamed. Validate added members exist, aren't blocked and stay within the 50-member cap.
- **Blocking enforced (S4):** no new DMs and no sending in an existing DM when either side has blocked the other. The composer shows "You blocked X · Unblock". Search excludes in both directions.
- **Public profiles (S1):** `/users/:id` returns `toPublicUser` only. Hide emails in member lists.
- **Message editing** (own text messages, "edited" label, `message:updated` event).
- **Conversation niceties:** date separators, a "jump to latest" button with a new-message count, drafts saved per chat, emoji in the composer, paste or drop images, delete-for-me vs delete-for-everyone (optional).
- **Settings page** replacing the dropdown-only profile edit: profile, theme, notifications, blocked users list, sessions/devices (from M2), delete account.
- **Moderation (minimal):** `/admin/reports` page for `role: admin` to review reports and ban a user (sets `isBlocked`, kills their sessions and sockets). Fix the report `refPath` (**S10**). _Can be deferred if you don't need it._
- Optional: message search within a chat (Mongo text index on `content`).

**Tests:** service tests for group rules and block enforcement. Component tests for settings forms. E2E for group lifecycle and blocking.

**Built (2026-12-08), with these choices:**
- System messages are real `Message` documents (`type: "system"`) with a structured `system` field (event, actor, targets, value). The client writes the text from the viewer's side ("You removed Linus"). They don't count as unread and don't notify.
- When the last admin leaves, the longest-standing remaining member becomes admin. When the last member leaves, the group is deactivated. Removing the only admin with "Remove as admin" is refused; leave instead.
- A blocked DM stays in the list and readable, but the composer is replaced. The other person only sees that they can't message. Starting a DM with someone blocked returns the existing chat if there is one.
- Delete account anonymises the user ("Deleted account") instead of hard-deleting, so their messages and groups stay intact. It asks for the password when the account has one.
- Search shows an email only when the query is that exact address.
- Editing goes over the socket with an ack (`message:edit`). `PATCH /messages/:id` exists too.
- Not done: delete-for-me, in-chat message search (both optional), and the E2E tests (moved to M7).

### Milestone 5: Hardening and performance (S–M)
**Goal:** safe under misuse and fine at moderate scale.

- Zod schemas for **every socket event**. Per-socket rate limiting (token bucket in Redis) for send, typing and react (**S3**).
- Server decides message `type`: clients can send `text` only. `image` comes only from the upload route, `system` only from the server (**S2**).
- Unique partial index for DMs (sorted member pair key) (**S8**). Check indexes against the main queries (chat list, messages by chat, unread aggregation).
- Chat list query: project only the needed member fields and paginate if the list is long. Cache invalidation for the profile cache on any profile change (the current cache serves stale `blockedUsers`).
- Graceful shutdown closes Socket.io, Mongo and all Redis clients. `/health` checks Mongo and Redis.
- Error tracking hook (Sentry or similar, optional) and structured request logging with request IDs.
- Upload limits: validate the real file type (magic bytes), not only the MIME header. Delete Cloudinary assets when avatars are replaced.

**Tests:** fuzz/negative tests for socket payloads. Rate-limit tests. A load smoke test (k6 or artillery: about 200 sockets, 20 msgs/s) to get a baseline.

**Built (2026-12-09), with these choices:**
- Every client socket event goes through one guard (`sockets/guard.ts`): a Redis token bucket first, then its Zod schema (`validations/socket.validation.ts`). Unknown keys are stripped and ids must be ObjectIds, so operator payloads never reach Mongo. Buckets are **per user, not per socket**: more tabs don't buy more budget, and the limit holds across nodes. If Redis is down the limiter lets events through (and logs).
- Over-limit or malformed sends and edits get an error ack. Deletes and reactions get an `error` event. Typing and read events are dropped quietly.
- S2 was already enforced (text only over socket and REST). It now has tests.
- DMs carry a `directKey` (both member ids, sorted) with a unique partial index. A losing concurrent create re-reads the winner's chat. Existing DMs need `npm run migrate:direct-keys -- --apply` (dry run without `--apply`); until then lookups fall back to the old member query.
- Indexes: chat list `{members, isActive, updatedAt}` (replaces the three single ones), history `{chat, _id}`. A test checks the main queries use an index.
- `GET /chats` takes optional `limit` + `before` (updatedAt). The default is still the whole list; the client doesn't page yet.
- The profile cache is cleared by User model hooks on every write, whatever the code path. Cache reads and writes fail soft.
- `/health` pings Mongo and Redis and returns 503 when either is down. Every request gets an `X-Request-Id` (a well-formed incoming one is reused) and one structured log line. JSON bodies are capped at 100 kB.
- Error tracking is a vendor-free hook (`utils/errorReporter.ts`, `setErrorReporter`). Sentry isn't installed.
- Uploads check the file's magic bytes. Avatars refuse GIF. Oversized files return 413. A replaced or deleted avatar (user or group) is removed from Cloudinary, but only for images in our own avatar folders. Group photo uploads check admin rights before uploading.
- Shutdown has a 10 s deadline. An unhandled rejection shuts down gracefully; an uncaught exception still exits at once.
- Load baseline (`npm run load:smoke`, local docker Mongo + Redis, one node, Windows dev machine): 200 sockets, about 16 msg/s achieved for 30 s, 0 failures. Send → ack p50 22 ms, p95 45 ms. Send → recipient p50 19 ms, p95 42 ms.

### Milestone 6: UI redesign (L)
Section 4 has the full audit from the unslop skill. It rated the UI **heavy slop**: signs show up across color, type, icons, copy and motion. That calls for the full process: confirm the direction (4.1), then fix the whole client in the skill's nine passes, one pass across every screen before starting the next.

0. The direction in 4.1 is confirmed. Start by screenshotting the logged-in screens (chat list, conversation, group details, modals) in both themes at 1440 and 375 wide, using a local or throwaway database. This audit could only render the auth pages (see 4.4).
1. **Spacing:** use the 4px scale. Sidebar 280. Chat rows one height with one gap. Remove `w-[320px]`, `rounded-[20px]`, `text-[10px]`/`text-[11px]` and other one-off values.
2. **Color:** replace the copied Material-3 token set with one graphite ramp (light and dark), three text roles and one orange accent that passes contrast (4.2). Drop the navy dark theme, the lavender light surfaces and the unused `.glass` utility. Move online/error into toned semantic tokens. The orange appears only on own bubbles, the primary action, unread counts and selection.
3. **Icons:** lucide only, 16px at 1.5 stroke, in the text-role colours. Replace emoji used as UI (`📷 Image`, picker tab icons).
4. **Copy:** rewrite the strings listed in 4.2 (copy). Remove the testimonial and the generic headline. Toasts only for failures the user can act on.
5. **Type:** keep Inter for the interface and Manrope for display (it's part of the existing brand). Weights 400–600 only (the base CSS forces 700 on every heading today). 12px minimum. Sentence case instead of uppercase tracked labels. No italic.
6. **Layout:** persistent three panes (list · conversation · details) that collapse responsively. One details panel replaces both the members `Sheet` and the hand-built profile overlay. Auth pages become a split layout with a product preview built in code (moment 2 in 4.1).
7. **Details:** radius by size (controls 8–10, cards 12–16, panels 16–20, bubbles 16 with an 8 inner radius on grouped corners), not pills everywhere. Shadcn/cva variants (`menuItem`, `iconButton`, `bubble`) replace the repeated `className` blocks. Visible focus rings. `aria-pressed` on reaction chips. Read state shown with the signature mark (4.1).
8. **Visuals:** no generated images in the app. The moments are the conversation itself and the coded preview on the auth page. Remove the blurred blobs. Redesign the doodle background, retinted to the new ramp at low contrast, in the conversation pane only.
9. **Motion:** replace `.transition-smooth` (`transition: all`) with named transitions on one curve, `cubic-bezier(0.22, 1, 0.36, 1)`, 120–180ms for hover/press and 160–220ms for menus. Typing dots may loop because typing is live. Theme switches with no flash (`next-themes`).

Also in this milestone:
- Message actions that work on touch (long-press) and keyboard (focus to reveal, context menu). `aria-live` for incoming messages and typing. 44px touch targets.
- Rewrite `client/DESIGN.md` from the confirmed direction and tokens, replacing the "Architectural Whisper" spec.
- Check against the unslop checklist at the end, including the template check: swap the name for another messenger's and see whether the screen still fits.

**Tests:** Playwright visual snapshots of key screens in both themes at three viewports. axe-core checks in E2E. A contrast unit test over the token pairs.

**Built (2026-12-10), with these choices:**
- Step 0 used a local docker Mongo + Redis. `npm run seed:demo` (server) creates four `@demo.local` users, a group and two DMs with replies and reactions. It's for local use only.
- Tokens live in `client/app/globals.css`, and `client/DESIGN.md` explains them. Light uses accent `#c2410c`; dark uses `#f97316` with dark text on it. `accent-ink` is a separate token for orange used as text. Dark `destructive` became `#ec5d61` to reach 4.5:1 on cards. `test/tokens.test.ts` checks 48 contrast pairs.
- Theme handling moved to `next-themes` (system default, no transition on switch). `ThemeInitializer` and the two doodle SVGs were removed. One `doodle.svg` is applied as a mask and tinted by a token.
- Layout: the details panel is inline at 1280px and wider (pinned state is persisted in `uiStore`) and a sheet below that. It replaces the members sheet and the profile overlay.
- Bubbles group by sender. Inner corners drop to 8, and the time, read mark and seen-by show only on the last bubble of a run. Message actions are available through a hover/focus toolbar, a context menu (right-click, Shift+F10, long-press) and keyboard focus on the bubble.
- The new group modal requires 2 other people, which matches the server's minimum (the old modal allowed 1 and the server rejected it).
- Success toasts were removed, except where the result isn't visible on screen.
- Still open: Playwright visual snapshots and axe checks. `@axe-core/playwright` isn't installed yet, and the snapshots need a seeded stack in CI, so both move to M7 alongside the E2E gate.

### Milestone 7: Testing completion and CI gates (M)
See section 5. Fill in coverage gaps, add the E2E suite to CI, and make the checks required for merge.

**Built (2026-12-11), with these choices:**
- **E2E:** 12 Playwright tests in `client/e2e/` cover all nine journeys in 5.2. `playwright.config.ts` starts its own API (:5100) and web app (:3100), so a dev session can keep running. Locally that's `next dev`; CI uses a production build. Setup that isn't under test (users, DMs, groups) goes through the API, and the UI is driven only for the behaviour being checked. Every test signs up users with unique emails, so the `chatapp_e2e` database never needs wiping. Admins are made with `server/scripts/e2e-db.ts`, which refuses any database not named `*_e2e`.
- **Test env:** the E2E API runs with `NODE_ENV=test`, 20 s access tokens (journey 1 waits one out) and `UPLOAD_DRIVER=memory`. That new driver keeps images in the API process and serves them from `/api/uploads/memory/:id`, so photo and avatar journeys need no Cloudinary. The server refuses to start with it in production.
- Message rows carry `data-message-id`, so tests can find a message with its actions and reactions.
- **Coverage gaps filled:** reactions (REST toggle rules, socket broadcast and refusals: service 10% → covered), the report flow (self-report, duplicates, filters, closing a report), the memory driver and the client hooks (`useRealtime` socket → cache wiring, typing, reactions, queries, presence: 3% → 85% of lines).
- **Coverage gates** (`npm run test:coverage`, run in CI) are a ratchet set a little under the 2026-12-11 numbers. Server: 85/72/90/88 (statements/branches/functions/lines), services ≥ 85% of lines (91.5% today). Client: stores and hooks ≥ 80% of lines (86% and 85%), lib ≥ 68%. Components are left to RTL + E2E, as 5.3 says.
- **CI:** server and client jobs (lint → typecheck → tests with coverage → build), then an `e2e` job with Mongo + Redis service containers that uploads the report and traces on failure. `nightly.yml` runs the load smoke every night.
- **Flaky timing fixed:** two socket rate-limit tests used fixed sleeps and failed under CPU load. They now poll or drain instead.
- **Not done here:** making the checks required for merge is a GitHub branch-protection setting on `main`; turn it on with `Server`, `Client` and `E2E` as required checks.

### Milestone 8: Deployment and production readiness (S–M)
- Pick hosts. Suggested: web on Vercel. API + Socket.io on a host that supports WebSockets and sticky sessions (Render, Fly or Railway). MongoDB Atlas. Upstash Redis (the adapter needs a TCP Redis URL).
- Same-site cookie setup from M2. `secure` and `sameSite` per environment. CORS allowlist from env.
- Separate env files per environment, secrets in the host's store, and a `.env.example` kept in sync.
- Seed script for demo users and chats. Backup and retention notes for Mongo.
- Release checklist: migrations (sessions collection, member `lastReadAt`, DM unique key backfill), smoke E2E against staging.

**Built (2026-12-13), with these choices.** [docs/deployment.md](docs/deployment.md) is the runbook.
- **Hosts:** the suggested ones. Web on Vercel (root `client/`), API + Socket.io on Render as a Docker web service (`server/Dockerfile`, `render.yaml` Blueprint, starter plan so sockets aren't dropped by idle sleep), Atlas and Upstash (TCP URL). The image runs on any container host; only `render.yaml` is Render-specific.
- **The server build didn't work before this:** `tsconfig.json` has `noEmit` and the code imports `.ts` paths, so `npm run build` emitted nothing and `npm start` had no `dist/`. `tsconfig.build.json` now emits with `rewriteRelativeImportExtensions`, and CI runs the build. The image is multi-stage, production dependencies only, runs as `node`.
- **Production guard:** with `NODE_ENV=production` the API refuses to start, listing every problem, on a short or placeholder JWT secret, a non-https or localhost `CLIENT_URL` or web origin, insecure cookies, `TRUST_PROXY=true` or a local Google callback (`utils/productionConfig.ts`). A Vercel production/preview build fails when `API_PROXY_TARGET` or `NEXT_PUBLIC_SOCKET_URL` is missing or local.
- **Cookies and CORS:** `COOKIE_SAMESITE` (default `lax`, which fits the same-site rewrite from M2; `none` needs secure cookies). `CORS_ORIGINS` adds web origins next to `CLIENT_URL` and `MOBILE_ORIGINS`.
- **Env files:** `.env.example` (local) and `.env.production.example` (what to put in the host's secret store; no env file on servers). A unit test fails when the server reads a variable either template doesn't list.
- **Proxy hops:** `TRUST_PROXY=2` for Vercel → Render, checked after the first deploy with the opt-in `LOG_CLIENT_IP` (adds `ip` and `X-Forwarded-For` to request logs).
- **Release scripts** (dry run unless `--apply`, compiled `:prod` variants for the image): `migrate:indexes` (create missing, drop replaced; startup never drops), the existing `migrate:direct-keys`, and `migrate:legacy-tokens`, which removes the plaintext `refreshToken` that pre-M2 user documents still carry. Member read state needs no migration (falls back to `readBy`).
- **Staging smoke:** five journeys are tagged `@smoke` and run against any deploy with `E2E_BASE_URL=… npm run test:e2e:smoke`, or from Actions (*Staging smoke*, manual, `STAGING_URL` variable).
- **Seed:** `seed:demo` refuses a non-localhost API unless `SEED_DEMO_PASSWORD` (12+ characters) is set.
- Web pages now send `nosniff`, `X-Frame-Options: DENY`, a referrer policy and a permissions policy.
- **Not done here:** creating the Atlas, Upstash, Render and Vercel accounts and services, and the first staging run, need your accounts. Scaling past one API instance needs websocket-only clients and a shared HTTP rate-limit store (written up in the guide, not built). Message photos aren't removed from Cloudinary when a message is deleted.

### Milestone 9: Random matching (S)
**Goal:** start a chat without knowing anyone's name or email. A user asks to be matched and is paired with another online user who is asking too, in a new direct chat.

- **Both sides opt in.** Only people who pressed "Find someone" are paired, so nobody gets a chat from a stranger they didn't ask for. If no one else is looking, you wait (the dialog says so after 20 s) until someone is.
- **Never matched with:** yourself, anyone either side has blocked, or anyone you already have (or had) a direct chat with.
- **Server:** the waiting room is one Redis sorted set (`match:queue`, user id → when they started waiting), shared by every node. Claiming the longest-waiting compatible person, or joining the queue when there is none, is one Lua script, so two people asking at once always pair with each other. A claimed partner who has no live socket (an entry left by a crashed node) is skipped. The pair gets a new DM through the normal `getOrCreateDirectChat` path (`chat:new` to both), opened by a `random_match` system message ("You and Grace were matched at random"). The person who was waiting gets `match:found`.
- **Socket events:** `match:find` (ack: `matched` with the chat, or `waiting`) and `match:cancel`. Both go through the guard: no payload, rate limited per user (`match:find`: 5 in a row, then one every 5 s). Disconnecting the socket that asked leaves the queue, so the queue only holds people who are online and looking. A new `{ blockedUsers: 1 }` index on users answers "who blocked me?"; run `migrate:indexes` on release.
- **Client:** "Random match" in the New chat menu and in the empty chat list opens `RandomMatchModal` (`useRandomMatch` hook). It explains matching first, shows a live waiting state with "Stop looking", opens the chat when matched, and cancels the search when the dialog closes. A search in progress asks again after a reconnect. The waiting dots are the typing dots, moved into a shared `LiveDots` (live, so allowed to loop).

**Tests:** socket integration tests (`server/test/integration/match.test.ts`: pairing, self, cancel, disconnect, blocks both ways, existing DMs, stale entries, rate limit) and component tests for the dialog and the system message wording.

**Built (2026-12-14).** Checked by hand with two local accounts: one waiting in the browser, the other asking over a socket; the waiting browser opened the new chat with the matched note.
- **Not done here:** no E2E journey yet (it needs two browser contexts asking at once). No filters (language, interests) and no "skip to the next person"; a match is an ordinary DM, so block and report work as usual.

---

## 4. UI audit (unslop skill, for Milestone 6)

_Run with the `unslop:unslop` skill on 2026-12-04, in audit-only mode: no code was changed. Evidence comes from reading all of `client/` and from rendering the pages that need no login (login at 1440 dark, signup at 375 light). The logged-in screens weren't rendered because the server's `.env` points at your cloud MongoDB/Upstash and I didn't want to create test accounts there. Those findings come from the code and get confirmed with screenshots at the start of M6._

**Verdict: heavy slop.** Signs show up across color, type, icons, copy and motion, so M6 runs the skill's full nine-pass process rather than a light polish.

### 4.1 Direction (confirmed 2026-12-04)
The skill works from five lines taken from the product, not from trends. Confirmed as written:

- **Product:** a real-time messenger for one-to-one and small group conversations (up to 50 people), with replies, reactions and photos.
- **Character:** warm, quick, plain-spoken.
- **World:** notes passed across a kitchen table: paper, pencil and ink, an orange lamp. This keeps the brand orange and the existing hand-drawn doodle. Surfaces stay neutral graphite. The warmth lives only in the accent and the doodle.
- **Moments:**
  1. The conversation itself: own bubbles carry the single accent, and shared photos are shown large with their own light.
  2. The auth page: a short live-looking conversation built in code with plausible names and messages, typing dots and a seen mark. It replaces the testimonial and the blobs.
- **Signature:** the read mark. A small pencil-stroke tick that goes from muted (sent) to two ticks (delivered) to orange (seen). It's used for receipts and nowhere else.

### 4.2 Audit: signs found
**Surfaces and color**
- Blurred blobs behind content: two `blur-3xl` orange circles on the auth brand panel (`app/(auth)/layout.tsx:38,45`). Fix: remove.
- Dark theme reads as navy blue, not neutral (`--background #111827`, surfaces `#1a2235`–`#2a3848`, `globals.css` `.dark`). The light theme is lavender (`#f9f9ff`, `#e8e8f0`, `#d7dae4` inputs). Fix: graphite ramp from the tokens.
- Two neutral systems clash: the chat doodle sits on grey `#ededed` while every other surface is lavender (`globals.css` `.bg-chat-doodle`).
- **Accent fails contrast.** In light mode `--ds-primary` is `#f97316` (not the `#9d4300` that `DESIGN.md` claims), with white text: **2.8:1**. The unread badge `#fd651e` on white: **2.98:1**. Both are under 4.5:1, so this affects the Sign in button, Create account, the send button and every own message bubble. Fix: white text on `#c2410c` (5.18:1), or dark text `#1a0a00` on `#f97316` (6.89:1, already used in dark mode).
- Every element highlighted: the orange fills the logo tile, all primary buttons, the "New chat" button, own bubbles, active reactions, the admin badge, unread badges and the 404 tile, so nothing leads. Hover jumps from bright orange to dark brown `#a73a00`. Fix: one accent, used on own bubbles, the primary action, unread counts and selection.
- Copied Material-3 token set (`surface-container-lowest…highest`, `tertiary`, `on-*`) plus shadcn tokens: two parallel systems. An unused `.glass` blur utility.
- Online status hardcoded as `text-green-500` outside the tokens.

**Type**
- Headings at 700–800: base CSS forces `font-weight: 700` on all `h1`–`h6`. `font-extrabold` on the auth headline and the 404. `font-bold` on 20+ titles, badges and counts. Fix: 400–600, hierarchy from size and color.
- Uppercase tracked labels at 10px: profile panel field labels (`ProfilePanel.tsx:201,220,242`), emoji picker category label (`ReactionPicker.tsx:142`). Fix: sentence case at 12px.
- Text below the minimum: `text-[10px]` on timestamps, unread counts, the admin badge, the composer hint and report hints. `text-[11px]` in edit profile. Fix: 12px minimum.
- Italic for emphasis: "No messages yet" (`ChatListItem.tsx:133`), deleted message bubble (`MessageBubble.tsx:227`). Fix: muted color.

**Icons**
- Emoji as UI: `📷 Image` in the chat list preview and the reply preview. ⚡😊👋❤️🎉 as emoji-picker tab icons. Fix: lucide `Image` icon plus "Photo"; category tabs as lucide icons or text. Emoji stay as content only.
- Default icon as logo: lucide `MessageCircle` in an orange rounded tile, repeated on auth, the sidebar, `/auth/success` and 404. Fix: a flat wordmark for "Chat2vent", or a simple one-color glyph from the doodle line style.
- Decorative icon tiles in the empty states: faded `MessageCircle`/`Sparkles` in rounded squares at 40–50% opacity (×3).

**Spacing**
- One-off values: `w-[320px]` sidebar, `rounded-[20px]` bubbles and skeletons, plus mixed half steps (`py-2.5`, `py-0.5`, `mt-1.5`, `mb-0.5`). Fix: 4px scale, sidebar 280.
- Fat rounded inputs on signup (seen on mobile): about 52px tall pills on a lavender fill. Fix: 40–44px controls with an 8–10 radius.

**Copy**
- Fabricated social proof: _"Finally a chat app that gets out of its own way…"_, attributed to "Alex R., Early user" on the login and signup brand panel. Fix: remove (unless it's a real quote you have permission to use).
- Headline that fits any product: "Conversations that matter." plus "A clean, focused space for real conversations — no noise, no clutter…". Fix: say what it does, e.g. "Direct messages and group chats, in real time".
- Greeting headlines and exclamation toasts: "Welcome back" (login title), "Welcome back, {name}!", "Welcome, {name}!", "Account created! Welcome, {name}!", "Profile updated!", "Avatar updated!", `Group "{name}" created!`. Fix: titles name the action ("Sign in", "Create account"). Success is shown in place, not toasted.
- Wrong or technical messages: "Socket error: {message}" toasted to users. "Join and start chatting in seconds." Signup password placeholder says "At least 8 characters" while validation allows 6.
- Trailing periods and wordy placeholders: "Search conversations…", "Search users to add…", "Describe the issue in more detail…", "Type a message…". Fix: "Search", "Add people", "Details (optional)", "Message".
- Permanent helper line "Enter to send · Shift+Enter for new line" under the composer. Fix: remove, or show keycaps once in an empty conversation.

**Components and details**
- Everything a pill or `rounded-2xl`: buttons, inputs, chat rows, search, menus, bubbles at 20px. No nested-radius logic.
- Glowing or solid pills for counts and meta: the solid orange "Admin" pill. Fix: quiet muted text "Admin".
- About 6-line `className` blocks repeated on every `DropdownMenuItem`, icon button and primary button instead of variants, which is why styles drift between screens.
- Two panel patterns: the Radix `Sheet` for members, and a hand-built fixed overlay for the profile (no focus trap, no Escape).
- Message actions appear on mouse hover only, so they're unreachable on touch devices and by keyboard. Reaction chips have no `aria-pressed`. Many custom buttons have no `focus-visible` style.
- Timestamp on every bubble, even grouped ones. No date separators. Relative time in the list without units ("5 minutes" instead of "5m").

**Visuals**
- Decorative filler on the auth brand panel (blobs plus a testimonial card). There's no product visual anywhere, though the app has a natural one: the conversation itself.
- The doodle background is the one product-specific visual and is worth keeping as the world. It needs retinting to the new ramp and checking for noise behind bubbles.

**Motion**
- `.transition-smooth` is `transition: all 0.2s` and is used on almost every interactive element. Fix: named transitions on the token curve.
- Theme applied in `useEffect`, so the page flashes the wrong theme on load (`useTheme.ts`).
- Allowed and kept: `animate-spin` loaders, `animate-pulse` skeletons, the `animate-bounce` typing dots (typing is live). The bounce could become a softer fade on the new curve.

### 4.3 Template check
Swap "Chat2vent" for any other messenger and today's screens still fit. The only product-specific things are the name and the doodle. After M6, the coded conversation preview, the pencil read mark and the paper-and-lamp world should make the screens recognisably this product.

### 4.4 Not covered by this run
- Logged-in screens weren't rendered (see the note at the top). Step 0 of M6 covers them.
- No story video was made (the skill's optional animated before/after). Ask for one at the end of M6 if you want it.

_Audit method: unslop by Damir Sokolovsky ([@heydamir](https://x.com/heydamir)), CC BY 4.0._

## 5. Testing plan

### 5.1 Layers and tools
| Layer | Tooling | Scope |
|---|---|---|
| Server unit | Vitest | Services with repositories mocked: auth rules, group rules, block rules, reaction toggle, pagination math, DTO serializers. |
| Server integration | Vitest + supertest + mongodb-memory-server (+ Redis via docker or `ioredis-mock`) | Every REST route: status codes, auth guard, validation errors, response shape. Cloudinary and Google are stubbed. |
| Socket integration | Vitest + socket.io-client against an in-process server | Auth handshake, rooms, delivery, acks, read receipts, typing, presence across multiple connections, rate limits, payload validation. |
| Client unit/component | Vitest + React Testing Library + MSW | Stores/query-cache updaters, axios refresh queue, hooks (`useTyping`, messages, presence), components (bubble variants, composer, chat list item, modals, forms). |
| E2E | Playwright (two browser contexts = two users), docker-compose backend | User journeys below. axe accessibility checks and visual snapshots in M6. |
| Load smoke | k6 or artillery (manual / nightly) | Connection count and message throughput baseline. |

### 5.2 Must-have E2E journeys
1. Sign up → log in → log out. Session survives a reload and survives access-token expiry (clock or short TTL in test env).
2. Two users: start a DM, exchange messages. Typing indicator, presence, read receipt and unread badge all update live.
3. Reply, react, delete. A reply to a deleted message shows correctly.
4. Image message upload and render (Cloudinary stubbed in test env).
5. Group: create with three users, add a member (they get `chat:new`), remove a member (they stop receiving), rename, last admin leaves → automatic promotion.
6. Block: blocked user can't message. Unblock restores it.
7. Network drop: go offline, send (pending), come back online → delivered once. Missed messages appear.
8. Edit profile and avatar. Change is reflected in the other user's view.
9. Report a message. Admin sees it and resolves it (if M4 moderation is in scope).

### 5.3 Rules
- Every bug fixed in M1–M5 gets a regression test that fails before the fix.
- Coverage targets (guidance, not a gate at first): server services ≥ 80%, client stores/hooks ≥ 70%. Components are covered by RTL + E2E rather than chasing a percentage.
- Test env: `NODE_ENV=test`, short JWT TTLs, seeded fixtures (`server/test/fixtures`), no real third-party calls.
- CI on every PR: lint → typecheck → unit + integration (server + client) → build → E2E (docker services). Required to pass before merge. Nightly: load smoke.

---

## 6. Decisions needed before or while building
1. ~~**Deployment topology**~~: same-site API via Next rewrites, built in M2 (2026-12-06). The socket connects to the API host directly with a token.
2. **Moderation/admin UI** in M4: build the minimal version or defer?
3. **Message editing, search, delete-for-me** in M4: in or out?
4. **Native app:** keep the mobile auth paths compatible (planned) but don't build the app here. Confirm.
5. ~~**UI direction (4.1)**~~: confirmed as written on 2026-12-04.

## 7. Suggested order
M0 → M1 → M2 → M3 → M4 → M5 → M6 → M7 → M8 → M9. M5 items can be pulled forward into M3/M4 where they touch the same files (socket validation goes well with M3). M6 can begin with the visual review and tokens while M4 is in progress, since those don't depend on each other.
