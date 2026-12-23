# Chat2vent: Completion Plan

_Prepared 2026-12-04 from a full read of `server/` and `client/`, plus typecheck, lint and a production build of both apps._

This plan has three parts: **functionality** (Milestones 0–5), **UI redesign** (Milestone 6) and **testing** (set up in Milestone 0, extended at every milestone, finished in Milestone 7). Milestone 8 covers deployment, and Milestone 9 adds random matching. Milestones 10–16 cover **security and privacy**, from the audit in section 8 (2026-12-15). Each milestone ends with exit criteria so it can be built, checked and merged on its own.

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

### Milestone 10: Urgent security fixes (S–M)
**Goal:** close everything in section 8 that a stranger or any signed-in user can exploit today. Ship this before any new feature. Finding numbers (S11 and up) refer to section 8.

- **Dependencies (S14).** Next.js to 16.5.1 or later, then the non-major fixes for the rest (`npm audit fix` covers every production advisory in both apps). Move `shadcn` to `devDependencies`: only its CSS is used, at build time, and it brings an MCP SDK and a web server into the production tree.
- **Mongoose upgrade trap (S24).** Mongoose 9.11.4 and later make `sanitizeFilter: true` in `config/db.ts` start working. It has never worked, and with it on the app's own queries fail: the chat list, sending, sessions and search all returned 500 in a probe. In the same commit as the upgrade, remove the option (and from `test/helpers/db.ts`) and make input validation the guard, with a test per route that an operator object like `{ "$ne": null }` is refused.
- **Account pre-hijacking (S11).** Until email verification exists (M11): when Google sign-in links to an existing password account whose email was never verified, remove the password, end every session, then link. Add a unique partial index on `googleId`.
- **Avatar URLs (S12, S13).** Drop `avatar` from `updateProfileSchema` and `createGroupChatSchema`; avatars change only through the upload routes. Store the Cloudinary `publicId` next to the URL and delete by that, never by parsing a URL. A one-off script lists users and groups whose avatar isn't ours or Google's, and clears them with `--apply`.
- **Refresh token exposure (S16).** Return a refresh token in the body only when the request sent it in the body, never when it came from the cookie.
- **Login throttling (S15).** Add a per-account failure limit (with a growing delay, not a hard lockout that lets a stranger lock people out) and a per-IP failure limit, both in Redis so they survive restarts. Refuse REST calls that skip Vercel: a secret header added on the web side and checked by the API, which makes `TRUST_PROXY=2` true for every REST request.
- **Uploads (S19, first half).** Check membership and the block state before the file is parsed or sent to Cloudinary.
- **Blocked reactions (S20, first half).** Reactions go through the same `requireCanPost` check as messages, and the emoji must be a real single emoji.

**Tests:** one regression test per finding that fails before the fix. The probes in section 8 describe each one.
**Exit:** `npm audit --omit=dev` shows no high or critical advisory in either app. Every 🔴 in section 8 has a passing regression test.

**Built (2026-12-16).** `npm audit --omit=dev` finds nothing in either app. The new tests were run against the old code first, and each finding's tests failed there.
- **Dependencies:** Next 16.5.2, Mongoose 9.13.6 (the trap was real: with `sanitizeFilter` left on, core routes failed). `test/integration/injection.test.ts` sends operator objects to every route that takes input; add a row with each new route.
- **S11:** users have an `emailVerified` flag, which only Google sign-in sets so far (M11 adds email). Accounts that were linked to Google before this fix and still have a password go through the same clean-up once, on their next Google sign-in: the person keeps Google and loses the password. For M11: accounts created with Google before today have the flag unset, so treat "has a Google id and no password" as verified.
- **S12, S13:** `migrate:avatars` also stores the Cloudinary id for existing uploads, but only where a single profile uses the photo. Without it, photos from before the fix would stay online after being replaced.
- **S15:** 5 free failures per account, then 5 s doubling to 5 minutes; 30 failures per IP in 15 minutes. An address the owner has signed in from before is counted apart, so a stranger failing on purpose can't keep them out there. `WEB_PROXY_SECRET` is new and required in production: set it on Vercel first (`docs/deployment.md`).
- **S20:** the client hides the reaction controls in a blocked chat.
- **Still to check:** the production build, the E2E journeys and a real request through the proxy with the secret set. Windows Smart App Control blocks Next 16.5.2's compiler on the dev machine (an unsigned file, too new to have a reputation), so `next dev` and `next build` don't run there for now. CI on Linux covers all three: the E2E setup has the secret on both sides.
- **Dev-only advisory left:** `mongodb-memory-server` pulls in an affected MongoDB driver. It runs only in tests, against a local database, and the fix is a major version.

### Milestone 11: Account security (M)
**Goal:** an account belongs to whoever controls its email, and stays theirs.

- **Email sending.** Mailjet behind a small `mail.service.ts` (`MAIL_DRIVER=mailjet`), with a console driver that logs and keeps messages in memory for dev, tests and E2E. Production refuses to start without it.
- **Email verification (S11).** New accounts verify by link: a single-use, hashed, 24-hour token. Unverified accounts can sign in, but can't start chats, be found in search or use random match. Existing accounts verify on next sign-in.
- **Password reset** by the same kind of token (30 minutes). It ends every session. The reply is the same whether or not the address exists.
- **Passwords (S26).** At least 10 characters, checked against the Have I Been Pwned range API (only the first 5 characters of the hash leave the server). Refuse more than 72 bytes instead of silently cutting. Existing passwords keep working until changed.
- **No account enumeration (S25).** Same message and same work for an unknown email, a Google-only account and a wrong password (compare against a dummy hash). Sign-up answers "check your email" either way.
- **Two-step sign-in.** TOTP with recovery codes, optional for users and required for admins. Passkeys are a later option.
- **Sessions (S31).** A 90-day absolute limit on top of the 7-day idle one. Email on a sign-in from a new device. Deleting an account, changing the email and turning off two-step need a fresh sign-in (password, or Google again for Google-only accounts, which today need nothing).
- **Login CSRF (S29).** Remove `express.urlencoded` and refuse auth requests whose `Origin` isn't an allowed one.
- **Admin (S33).** An append-only log of moderation actions (who, what, when, why), shown on the admin page. Reporter emails hidden unless opened.

**Tests:** integration tests for token reuse and expiry, reset ending sessions, response parity for enumeration, two-step sign-in. E2E for verify and reset using the dev mail driver.
**Exit:** someone who signs up with another person's email gets nothing from it. No sign-in, sign-up or reset response says whether an address is registered.

**Built (2026-12-20), with these choices:**
- **Sign-up and the exit criterion.** Sign-up answers 202 "Check your email" for a new and a taken address alike, and creates no session. A new account is marked `pendingSignup` and can't sign in with its password until the link is opened, so someone who signs up with another person's email gets nothing. The owner of a taken address gets a "someone tried to sign up" note instead, or a fresh link if their own sign-up is still pending. Accounts from before this change keep signing in unverified, with the M11 limits.
- **S25.** Sign-in gives one message for an unknown email, a Google-only account, a pending account and a wrong password, and always runs bcrypt (a dummy hash when there's no password). Tests compare responses and timing.
- **S26.** 10 to 72 bytes. HIBP range check with padding, a 3 s timeout, and it fails open, so an HIBP outage never blocks sign-up. A breached password gets 422. `PWNED_PASSWORDS_CHECK=off` only for tests and E2E; production refuses to start with it off.
- **Two-step.** Our own RFC 6238 TOTP (tested against the RFC vectors): ±1 step, each code used once. The secret is sealed with AES-256-GCM under `TWO_FACTOR_ENCRYPTION_KEY`, which production requires and which must differ from the JWT and proxy secrets. 10 recovery codes, stored hashed. Password sign-in returns a 5-minute challenge (5 tries). Google sign-in hands the challenge to `/login` in the URL fragment. Admin routes need an admin with two-step on, in a session that passed it, so an admin can't turn it off.
- **S31.** Sessions end 90 days after sign-in, whatever the refreshes. New-device emails key on an http-only `deviceId` cookie (web) or a device id (mobile); an account's first device is silent. A "fresh sign-in" is 10 minutes since signing in or since `POST /auth/reauth`, or since a Google round trip with `intent=reauth` for Google-only accounts. Also from the S31 finding: access tokens no longer carry the email, `HS256` is pinned on both sign and verify, and mobile Google sign-in needs PKCE (S256).
- **S29.** `requireAllowedOrigin` on `/api/auth`: a write with a foreign `Origin` gets 403. A missing `Origin` (mobile, curl) passes: browsers always send one on a cross-site write.
- **S33.** `ModerationLog`, append-only in the model (updates and deletes throw). It records bans and unbans (a reason is required), report status changes (optional note) and reporter reveals (reason required). The admin page shows the log, and a report shows the reporter's name, with "Show email" behind a reason.
- **Not done here:** changing the email isn't a feature yet, so its fresh-sign-in rule waits for it. Google re-auth for Google-only accounts is web-only; the mobile app has to sign in again. Passkeys are later.
- **Release:** set `TWO_FACTOR_ENCRYPTION_KEY` (Render generates it). Run `migrate:indexes` for the `moderationlogs` collection. Every admin turns on two-step in Settings before the moderation tools work again.
- **Known gap:** the staging smoke's DM journeys sign up throwaway users, and those now need the emailed link, which staging doesn't expose. They need pre-made verified accounts (see `docs/deployment.md`).

### Milestone 12: Abuse resistance and web hardening (M)
**Goal:** one bad client can't flood people, the server or the bill, and an injected script can't do much.

- **Content Security Policy (S17).** Nonce-based `script-src` set in `proxy.ts`, `connect-src` limited to self and the socket host, `img-src` to self, Cloudinary and Google avatars, `frame-ancestors 'none'`. Ship as report-only first. Add HSTS explicitly. A nonce makes pages render dynamically, so check load times.
- **REST limits match socket limits (S19).** REST sends, edits, deletes and reactions spend from the same per-user Redis buckets as the socket events. New buckets for starting DMs, creating groups, adding members, reports, search and uploads (count and bytes per day). Move `express-rate-limit` to a Redis store.
- **Sockets (S28).** `maxHttpBufferSize` 64 kB, at most 10 sockets per user, a handshake limit per IP, websocket-only transport (also needed for scaling). Re-check membership after joining rooms, so someone removed during the handshake can't stay in the room. Keep failing open when Redis is down, but with a small in-process fallback limit.
- **Clean errors (S30).** One ObjectId check for every id and cursor in a route, so bad ids get 404 or 422, not 500. Socket acks send only `ApiError` messages; anything else becomes "Something went wrong".
- **Image optimizer (S36).** Limit `remotePatterns` to our own Cloudinary cloud and folder.
- **Supply chain (S35).** CI: `permissions: contents: read`, actions pinned to commit SHAs, an `npm audit --omit=dev --audit-level=high` step, Dependabot, CodeQL and secret scanning.

**Tests:** limit tests for each new bucket, REST and socket sharing one budget, the handshake race, a Playwright check that pages load with no CSP violation.
**Exit:** CSP enforced with no violations in the E2E run. No single account can send more than the socket limit by any route.

**Built (2026-12-21), with these choices:**
- **S17.** `client/lib/csp.ts` builds the policy and `proxy.ts` sends it with a fresh nonce per page. It is enforced by default; `CSP_REPORT_ONLY=true` switches a deploy to report-only, so trying it out needs no code change. `style-src` keeps `'unsafe-inline'`, because React style attributes, the toasts and the scroll lock need it. Zod probes `new Function()`, which the policy blocks and reports, so the client imports Zod from `lib/zod.ts`, which turns that off (a lint rule checks). HSTS is two years, without subdomains or preload.
- **Load times.** Every page now renders per request. On a local production build `/login` takes 9 ms (p50) and 15 ms (p95), against 2 ms for a static file. Pages can no longer be cached at the edge, so on Vercel the first byte also costs a trip to the function; check that after the deploy.
- **S19.** One set of buckets (`rateLimit.service.ts`), spent by REST and sockets alike. New ones: opening a DM 10 then 30 an hour (an existing DM is free), groups 5 then 10 an hour, people added 150 then 150 an hour, reports 10 then 10 an hour, search 30 then 1 a second, uploads 20 then 1 every 5 s, plus 200 uploads and 250 MB a day. REST answers 429 with `Retry-After`. `express-rate-limit` uses our own small Redis store instead of a new package.
- **S28.** As planned, plus a limit on reconnects per user. Sockets reach the API without passing Vercel, so they have their own hop count, `SOCKET_TRUST_PROXY`, and `LOG_CLIENT_IP` also logs handshakes. The 11th tab or device is refused with "Too many connections" and tries again every 30 s. With Redis down, each instance counts in memory.
- **S30.** `utils/objectId.ts` checks ids: 404 for a bad id in the path, 422 for one in a body or cursor.
- **S36.** The web app needs `CLOUDINARY_CLOUD_NAME` on Vercel (`none` without uploads); a hosted build fails without it. Only `chat-app/messages` photos go through the optimizer. (Since M13 it takes no remote photos at all.)
- **S35.** As planned. The secret scan is gitleaks over the whole history. Its "looks random" rule is off in `server/test/`, where the values are made up.
- **Release:** see "Milestone 12 only" in `docs/deployment.md`.
- **Found here, fixed right after:** two older races in the web app's live updates. A chat created between the first chat-list load and the first socket connection didn't appear until a reload: every connect now refetches, the first one included. A message sent while a conversation (or an older page of it) was loading could vanish from view: live updates made during a request are applied again on top of its response (`client/lib/liveQuery.ts`).

### Milestone 13: Privacy controls (M)
**Goal:** people decide who can see and reach them.

- **Privacy settings**, stored on the user and enforced on the server: last seen and online (everyone, people I chat with, nobody), read receipts on or off, typing on or off, who can message me, who can add me to groups, findable by email on or off. Receipts and last seen are mutual: hide yours and you don't see others'.
- **Blocking that holds (S20).** A blocked person gets no presence, last seen, typing, receipts or avatar changes, over REST or socket. `GET /users/:id` answers as if the profile were private.
- **Profiles (S21).** People you share no chat with see name and avatar only.
- **Message requests (S27).** A first DM from someone you share no chat with lands in "Requests": no receipts or notifications, photos not loaded, at most 3 messages until you accept. Accept, delete or block. Random matches skip this, since both sides asked.
- **Group invites (S27).** Being added by someone outside your allowed list becomes an invite to accept. New members see history only from when they joined (per group, default on).
- **Search (S22).** Take `email` out of the text index. An email matches only when typed in full, and only if that person allows it. Needs `migrate:indexes`.
- **Private photos (S18).** Upload as Cloudinary `authenticated` assets and serve them through short-lived signed URLs, handed out only to current members. Strip EXIF and GPS data explicitly and test it. Migrate existing photos.
- **This device (S34).** Setting to hide message text in notifications. Drafts cleared after 7 days. `Clear-Site-Data` on sign-out.

**Tests:** a matrix test of viewer (stranger, contact, blocked) against field (last seen, online, typing, receipt, avatar) over REST and sockets. Component tests for the settings page. E2E for a message request.
**Exit:** two accounts that blocked each other can't learn anything new about each other. A photo URL stops working after it expires and after its message is deleted.

**Built (2026-12-22), with these choices:**
- **Settings.** Defaults: last seen and group adds for contacts, messages from everyone (strangers land in Requests), receipts, typing and email search on. A contact is someone you share an active chat with; an unanswered request doesn't count, or writing to someone would be a way in. The rules are pure functions in `server/utils/privacy.ts`, and REST and sockets both go through them. "Nobody" for last seen also hides others' from you. Typing isn't mutual.
- **Private is not "offline".** A field someone keeps private is left out of the response instead of sent empty, and the web app then shows nothing. Delivery ticks count as presence, since being delivered to means being online.
- **S20.** Applies both ways, in shared groups too. Group messages still flow between two people who blocked each other; receipts, typing, presence and the blocked person's view of the photo don't. The person who blocked still sees the other's photo, to know who they blocked. Someone already connected loses what they could see at once (`user:hidden`).
- **S21.** A stranger's profile is name and photo. The join date is for contacts.
- **Requests (S27).** The chat appears for the other person with the first message, not when it's opened. They can't reply or react before accepting. Deleting a request isn't reported to the sender, whose limit of 3 stays used up; writing to that person later accepts it. The limit is counted in one atomic update, so parallel sends can't pass it. Requests make no toast, notification or number in the tab title.
- **Invites (S27).** Shown in Requests too, with the group's name, photo, size and who asked. Admins see who hasn't answered and can cancel. A block between the two, a closed group or a deleted inviter takes the invite back. "Hide earlier messages" is a switch in the group's details. What a member could already see stays visible when it's turned on later. Quotes of older messages say "A message from before you joined".
- **S22.** Until `migrate:indexes` has run, the old index with emails stays in use, so run it with the release.
- **S18.** Photos are stored as `authenticated` and served by our own API at `/api/photos/:id`, not by a Cloudinary URL. The link is signed for one reader, lasts 15 to 30 minutes, and every request checks again that the reader may see the message, so leaving, removal, a ban or deleting the message stops it at once. Browsers keep a copy but must ask before using it. The cost: photo traffic now passes through the API, and photos aren't resized. Admins get links only for reported messages.
- **Metadata (S18).** `server/utils/stripMetadata.ts` rewrites JPEG, PNG, WebP and GIF files before they're stored, avatars included. Only the JPEG orientation and colour profile are kept. A file that doesn't hold together is refused.
- **S34.** Signing out sends `Clear-Site-Data: "cache", "storage"`. The theme and other device settings are put back, since they say nothing about the account.
- **Not done here:** retrying a photo deletion that failed at Cloudinary, and photos of messages deleted before this release (both M14). `Clear-Site-Data` works over https and on localhost only.
- **Release:** see "Milestone 13 only" in `docs/deployment.md`.

### Milestone 14: Deleting and disappearing messages (M–L)
**Goal:** when someone removes a message it is really gone, and they choose for whom.

Where it stands: today's single "Delete" is already delete for everyone (the text is wiped and a "Message deleted" note stays), but the photo file stays on Cloudinary at a working URL.

- **Keep evidence first (S23).** A report saves its own copy of the reported message and the 5 before it, readable by admins only and deleted 90 days after the report closes. Only members of the chat can report a message. This must land before anything below, or disappearing messages become a way to abuse people without trace.
- **Delete for everyone.** Keep today's rule (sender, no time limit). Also delete the photo from Cloudinary, through a retried queue so a Cloudinary outage doesn't lose the deletion. Group admins can remove anyone's message ("Removed by an admin").
- **Delete for me.** `hiddenFor: [userId]` on the message (groups are capped at 50). Every read path has to respect it: history, unread counts, reply previews and the chat list preview. `chat.lastMessage` is shared by all members, so the preview needs a per-user lookup when the latest message is hidden. Your other devices get `message:hidden` through your user room.
- **API.** `DELETE /messages/:id?scope=me|everyone`, with the same `scope` on the socket event. The menu shows both choices on your own messages and "Delete for me" on others'. Multi-select for several messages.
- **Clear chat and delete chat.** A `clearedAt` mark per member in `ChatMemberState`: messages before it aren't served to that person. A deleted chat comes back on the next message, without the old history.
- **Disappearing messages.** Per-chat timer: off, 24 hours, 7 days or 90 days. Either person can change it in a DM, admins in a group. A system message records each change, and it applies to new messages only. A default for new chats sits in Settings.
  - The message gets `expiresAt` when sent. Every read filters on it, because Mongo's TTL job runs only about once a minute.
  - A sweeper (one node at a time, Redis lock) deletes photos, messages and reply previews, fixes `lastMessage`, and emits `message:expired`. A TTL index an hour later is the safety net; TTL alone would leave the photos behind.
  - Clients remove messages on their own timer too, including from the query cache and open notifications.
- **View-once photos** (optional): the signed URL from M13 is issued once per recipient.
- **Your data (S37).** Export my data (JSON plus photos). Account deletion offers "also delete my messages". Retention periods for sessions, reports and logs written down on a privacy page.

Say plainly in the UI that none of this stops a screenshot, and in the privacy page that database backups keep deleted content until they rotate out (7 days or more, see `docs/deployment.md`).

**Tests:** delete for me against every read path, sweeper (photo removed, preview fixed, crash halfway), a timer change affecting only new messages, reporting a message that then expires. E2E with a short timer in the test env.
**Exit:** after delete for everyone or expiry, the text is in no collection except an open report, and the photo URL returns 404.

**Built (2026-12-22), with these choices:**
- **Evidence (S23).** A report copies the reported message and the 5 visible before it, with sender names, into the report itself. Only admins read it; admins get photo links from the copy, so they keep working after the message goes. A copy is deleted 90 days after the report is resolved or dismissed (`evidenceUntil`). Reporting needs membership and that the message is visible to you; a message you can't see answers 404, not 403.
- **Photo deletion queue.** Every photo deletion goes through `photodeletions`: written before the message is wiped, then tried at once, retried from 1 minute doubling to 6 hours. A file still used by a live message or by any report evidence is skipped, not deleted. The exit test checks that the photo link answers 404.
- **Delete for everyone.** No time limit for the sender. A group admin can remove anyone's message, which then reads "Removed by an admin". System notices can't be deleted. The edit mark goes with the text.
- **Delete for me** hides the message on every read path: history, counts, quotes ("A message you deleted" reads as deleted), the chat list preview (looked up per person when the shared `lastMessage` is hidden), receipts and edits. Multi-select sends up to 100 at once (`POST /messages/delete`); all must be in one chat.
- **Clear and delete chat.** `clearedAt` per member; history starts at the later of it and the group-join mark. Delete chat is clear plus hide, for DMs only (leave a group instead). A hidden DM comes back on the next message, from either side, without the old history.
- **Timers.** Off, 24 hours, 7 days or 90 days. In a DM either person can set it unless the chat is blocked or a request; in a group, admins only. New chats take the creator's default from Settings. `SHORT_TIMERS=on` adds a 10-second choice for tests outside production.
- **Sweeper.** Every `SWEEP_INTERVAL_MS` (30 s), one node at a time through a Redis lock: queue photos, repoint `lastMessage`, delete messages, emit `message:expired`, then purge expired report evidence. Each step is safe to repeat after a crash; reads filter on `expiresAt` meanwhile, and the TTL index catches anything left an hour later. Clients drop expired messages and notifications on a 1-second tick.
- **Your data (S37).** Settings has "Export my data" (JSON with photo links, not the files: the links work for 15 to 30 minutes) and account deletion has "also delete every message and photo I sent". `/privacy` lists what's kept and for how long, that backups keep deleted content until they rotate out, and that nothing stops a screenshot; the delete dialog and timer menu say the same.
- **Not done:** view-once photos (optional), and the E2E run with a short timer; the timer paths are covered by integration tests with a moved clock.
- **Release:** see "Milestone 14 only" in `docs/deployment.md`.

### Milestone 15: End-to-end encrypted direct chats (L)
**Goal:** only the two people in a DM can read it. Not the server, the database host or whoever runs the app.

**Start with a spike (1 session) that ends in a written protocol choice.** Use an audited implementation; don't design one. Candidates: MLS (RFC 9420, e.g. OpenMLS compiled to WebAssembly), which also covers groups in M16, or Matrix's vodozemac (Olm/Megolm) in WebAssembly. Signal's official library targets Node and native apps, not browsers. Recommended: MLS, if the spike shows a maintained browser build.

- **Keys.** Each device makes its own identity key. Private keys stay in IndexedDB as non-extractable WebCrypto keys where the library allows it, or wrapped by one. The server stores public keys and one-time prekeys only.
- **Messages.** New `type: "encrypted"` holding the ciphertext, one copy per recipient device (or per MLS group). The server still sees who, when and size; say so in the app.
- **Several devices, and history.** A new device can't read old messages unless the user restores a key backup, encrypted with a recovery phrase the server never sees. Lose every device and the phrase, and the history is lost. The UI has to say this before it's turned on.
- **Verification.** A safety number or QR code to compare, and a note in the chat when someone's keys change.
- **Photos.** Encrypt in the browser with a one-time key sent inside the message. Cloudinary can't resize or check encrypted files, so resize in the browser first and store the result as a plain file (R2, S3 or Cloudinary `raw`).
- **What changes elsewhere:**
  - Reports: the reporter's app sends the decrypted messages, with a proof the server can check that they weren't made up (message franking).
  - Chat list previews, reply previews and notifications are decrypted on the device. Edits are new ciphertexts.
  - Server-side message search is off the table; search on the device instead.
  - Old messages stay as they are and are labelled "not encrypted".
  - WebCrypto needs https or localhost, so testing from a phone over plain http on the LAN stops working. Use a dev certificate.
- **Honest limit.** In a web app the server delivers the code that does the encrypting, so a hacked server could ship code that leaks keys. The M12 CSP, pinned dependencies and no third-party scripts lower that risk but don't remove it. The native app would.

**Depends on:** M12 (CSP: any XSS reads everything), M14 (evidence copies, and expiry that works on ciphertext).
**Tests:** test vectors from the protocol, two devices per user, lost and reordered messages, key change warning, and an integration test that the database and logs never contain the text.
**Exit:** a full database dump plus server logs reveals no DM text or photos. An outside review of the key handling before it's called "end-to-end encrypted" in public.

**Built (2026-12-23), with these choices.** [docs/encryption.md](docs/encryption.md) has the protocol choice, the key handling, and what it doesn't protect.
- **Protocol.** Olm and Megolm from Matrix's `matrix-sdk-crypto-wasm`, whose core (vodozemac) is audited. The spike found no MLS build for browsers that was audited, maintained and under a licence we can use. Megolm carries over to groups in M16.
- **Keys.** Each browser is its own device. Its key store is encrypted with a key wrapped by a non-extractable WebCrypto key. The server holds public keys, one-time keys, and things only the recovery phrase opens.
- **Recovery phrase.** 12 words made on the device, with the cost of losing them explained first and two words asked back. A new browser stays locked until it's entered. It can be changed; starting over without it loses the history.
- **On by default (decision 8)** for a new DM when both people have set it up (`ENCRYPT_NEW_DMS`). Older DMs can be turned on by either person. It can't be turned off again, and earlier messages are labelled "Not encrypted".
- **Verification.** A 60-digit number to compare. A notice appears when someone's keys change, and if you had verified them, nothing more is sent until you say so.
- **Photos** are resized and encrypted in the browser and stored as raw files.
- **Reports** carry the text and a proof the server checks (message franking), for the reported message and the 5 before it.
- **Several tabs** share one engine; another takes over when its tab closes.
- **Not done:** the outside review, which the exit asks for before calling this "end-to-end encrypted" in public (the app says "encrypted chats"); a QR code for the number; search on the device.
- **Release:** see "Milestone 15 only" in `docs/deployment.md`.

### Milestone 16: Encrypted groups (L)
**Goal:** the same promise for groups of up to 50.

- Group keys change whenever someone joins, leaves or adds a device, so removed members can't read later messages and new ones can't read earlier ones.
- Membership changes are signed by an admin's device, so the server can't quietly add a listener.
- Group name and photo encrypted too. System messages stay readable by the server, since it needs membership to deliver.
- Every member's app must support it before a group switches over.

**Tests:** join, leave and remove with three or more devices online and offline, two admins changing members at once, load smoke at 50 members.
**Exit:** M15's exit criteria hold for groups.

**Built (2026-12-23), with these choices.** [docs/encryption.md](docs/encryption.md#groups) has how it works and what it doesn't protect.
- **Signed member lists.** Every change of people or admins comes with the next list, signed by the admin's device and naming the hash of the one before. Devices encrypt only for people on a list they could check, so someone the server adds by itself gets nothing until an admin confirms them.
- **New keys** whenever the devices a message is for differ from last time: joins, leaves, removals, new and lost devices. A message encrypted for an older list is refused and encrypted again.
- **Two admins at once.** The second change is refused, and that app signs again on top of the first.
- **Name and photo** are encrypted with a key of their own, which people with an open invite get too. The chat says "renamed the group", without the name.
- **On by default** for new groups where everyone picked is ready (`ENCRYPT_NEW_GROUPS`). Otherwise the group starts readable, and the app says so. An admin can switch an older group over once every member's app supports it; browsers unused for 14 days aren't waited for.
- **Leaving** needs no signature. An admin's app takes the person off the list later; meanwhile nobody encrypts to them.
- **When the last admin is gone** without naming someone, the others have to accept the new admin's list.
- **Not done:** the outside review (still open from M15, now with the member lists in it); devices comparing lists with each other, so a server that holds back a newer list from some members goes unnoticed; a load test at 50 members against a deployed server (the 50-member test runs the real encryption in process).
- **Release:** see "Milestone 16 only" in `docs/deployment.md`.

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
2. **Moderation/admin UI** in M4: build the minimal version or defer? Build the minimal version
3. **Message editing, search, delete-for-me** in M4: in or out? Yes build it
4. **Native app:** keep the mobile auth paths compatible (planned) but don't build the app here. Confirmed. Do not build the native app yet.
5. ~~**UI direction (4.1)**~~: confirmed as written on 2026-12-04.
6. **Email provider** (M11): Resend, Postmark or SES. Verification and password reset need one, plus a domain to send from. Will be using Mailjet with personal email as sender instead of a custom domain
7. **What "encrypted" should mean** (M15): end-to-end, so not even you can read chats (recommended, and what the milestone assumes), or encrypted in the database only, which is far smaller but leaves the server able to read everything. End-to-end means people can lose their history, and moderators see only what's reported. **Built as recommended.**
8. **Encryption on by default or opt-in** (M15). Recommended: on for every new DM once it's proven, with no mix of modes inside one chat. **Built as recommended**, for DMs where both people have set it up, and since M16 for groups where everyone has.
9. **Delete for everyone** (M14): keep it unlimited as today (recommended), or a time window such as 48 hours.
10. **Message requests** (M13): on by default (recommended), or only when the person chooses. **Built as recommended.**

## 7. Suggested order
M0 → M1 → M2 → M3 → M4 → M5 → M6 → M7 → M8 → M9 → M10 → M11 → M12 → M13 → M14 → M15 → M16. M5 items can be pulled forward into M3/M4 where they touch the same files (socket validation goes well with M3). M6 can begin with the visual review and tokens while M4 is in progress, since those don't depend on each other.

For the security milestones: **M10 comes before anything else and before a public launch.** M11 and M12 don't depend on each other. M14 can go ahead of M13 if deleting and disappearing messages matter more to you, but it then has to bring M13's signed photo URLs with it. M15 needs M12 and M14 finished first.

---

## 8. Security and privacy audit (for Milestones 10–16)

_Run on 2026-12-15 against `m9-random-match` (b8aeb20). It covered all server source, the client's auth, network, storage and message-rendering code, the CI and deployment config, git history (scanned for committed secrets) and `npm audit` for both apps. No application code was changed. Findings marked **Probed** were reproduced with throwaway tests against the in-memory test database, with Cloudinary mocked; **Code** means found by reading; **Advisory** means published against the installed version._

**Verdict:** the foundations are good, but four problems need fixing before the app is public: two let one user harm another's account or photos, one removes the limit on password guessing, and one is a set of outdated packages. Privacy is the larger gap: the server can read every message, deleted photos stay online, and blocking leaks.

Severity here: 🔴 exploitable now with real harm, fix first · 🟠 real weakness or privacy gap · 🟡 hardening.

### 8.1 Findings
| # | Sev | Finding | Where | Checked | Fix in |
|---|---|---|---|---|---|
| S11 | 🔴 | **Account pre-hijacking.** Emails are never verified, so anyone can sign up with someone else's address. When the real owner later uses Google sign-in, Google is linked to that same account, and the attacker's password **and** open session keep working. They can then read everything the victim writes. | `auth.service.ts` `googleAuthService` | Probed | M10 ✓, M11 |
| S12 | 🔴 | **Any user can delete any other user's or group's photo.** `PATCH /users/me` accepts any avatar URL. Set yours to the victim's photo URL, change it again, and the server deletes "your old photo", which is theirs. | `user.validation.ts`, `user.service.ts`, `upload.service.ts` | Probed | M10 ✓ |
| S14 | 🔴 | **Outdated packages with published holes.** Production packages: server 3 critical and 7 high, client 3 critical and 17 high. The ones that matter here are below this table. | both `package-lock.json` | Advisory | M10 ✓ |
| S15 | 🔴 | **Password guessing isn't really limited.** The login limit counts per IP *and* email, so one IP can try many accounts, and many IPs one account. Calling the API host directly also lets a caller invent its own IP (already noted in `docs/deployment.md`), which resets the limit at will. With 6-character passwords allowed, that's enough to break in. | `rateLimiter.middleware.ts`, `TRUST_PROXY=2` | Code (not tried on a live deploy) | M10 ✓ |
| S13 | 🟠 | **Tracking through avatars.** The same field, and the avatar on group creation, accepts any address, including plain `http://`. Everyone who sees that avatar sends their IP address to its owner. | `user.validation.ts`, `chat.validation.ts`, `UserAvatar.tsx` | Probed | M10 ✓ |
| S16 | 🟠 | **Scripts can get the refresh token.** Sending `X-Client-Type: mobile` to `/auth/refresh-token` returns the token from the httpOnly cookie in the body. Any XSS could take a 7-day session, which the cookie is there to prevent. | `auth.controller.ts` `sessionResponse` | Probed | M10 ✓ |
| S17 | 🟠 | **No Content Security Policy.** No XSS was found (React escapes everything, no raw HTML), but nothing would contain one. HSTS is left to the host. | `client/next.config.ts` | Code | M12 ✓ |
| S18 | 🟠 | **Photos are public links that never die.** Anyone with the URL can open a chat photo without signing in, and it stays on Cloudinary after the message or the account is deleted. | `upload.service.ts`, `message.service.ts` | Probed | M13 ✓, M14 ✓ |
| S19 | 🟠 | **REST skips the socket limits.** Sends are held to 2 a second over the socket but 600 a minute over REST, and starting DMs, reports and 5 MB uploads have no limit of their own. Someone outside a chat can still make the server upload to Cloudinary: the file is stored, then the 403 is sent. | `routes/*`, `message.controller.ts` `sendImageMessage` | Probed (upload), Code | M10 ✓, M12 ✓ |
| S20 | 🟠 | **Blocking leaks.** A blocked person can still react to your messages, and a "reaction" can be any text up to 10 characters, so it works as a message. They also still see you online, last seen, typing and reading. | `reaction.service.ts`, `chat.handler.ts`, `presence.service.ts` | Probed (reaction, last seen), Code | M10 ✓, M13 ✓ |
| S21 | 🟠 | **No privacy settings.** Any signed-in user can read anyone's online state, last seen and join date. Receipts and typing can't be turned off. | `user.controller.ts` `getUserProfile` | Probed | M13 ✓ |
| S22 | 🟠 | **Search reveals emails by halves.** The text index includes `email`, so searching "acme" finds `jane@acme-corp.com`. The address is hidden but the match gives it away. | `user.model.ts`, `user.repository.ts` | Probed | M13 ✓ |
| S23 | 🟠 | **Deleting beats reporting.** A report stores only the message id. Delete the message and the moderator sees nothing. Separately, someone outside the chat can report a message if they know its id. | `report.service.ts` | Probed | M14 ✓ |
| S24 | 🟠 | **The NoSQL-injection guard does nothing, and fixing it breaks the app.** Installed Mongoose 9.3.3 ignores `sanitizeFilter` when set on the connection (GHSA-gg4r-jv3p-qx3c). No injectable route was found, since inputs go through Zod or are strings. The danger is the upgrade: see M10. | `config/db.ts` | Probed | M10 ✓ |
| S25 | 🟠 | **You can tell who has an account.** Sign-in takes about 245 ms for a known email and 5 ms for an unknown one. Sign-up says "Email already in use", and Google-only accounts get their own message. | `auth.service.ts` | Probed | M11 |
| S26 | 🟠 | **Weak passwords, no way back in.** 6 characters is enough, "password" is accepted, and nothing past 72 bytes is checked although 100 characters are allowed. There's no password reset and no second factor, not even for admins. | `auth.validation.ts` | Probed (72 bytes), Code | M11 |
| S27 | 🟠 | **Strangers can reach you without asking.** Anyone can DM anyone or add them to a group, and new members can read the group's whole history. | `chat.service.ts` | Probed (groups) | M13 ✓ |
| S28 | 🟠 | **Sockets are loosely bounded.** 1 MB messages (the default), no cap on sockets per user or handshakes per IP. Someone removed from a group while their socket is connecting stays in its room until they reconnect. | `sockets/index.ts` | Code | M12 ✓ |
| S32 | 🟠 | **The server can read everything.** Messages are plain text in MongoDB, so a database leak, the host or an admin exposes all of them. | `message.model.ts` | Code | M15 ✓ (DMs), M16 ✓ (groups) |
| S29 | 🟡 | **Login CSRF.** The API accepts form posts from any site, so a page can sign a visitor into the attacker's account, where what they type can be read. | `app.ts` `express.urlencoded` | Probed (the API accepts it) | M11 |
| S30 | 🟡 | **Internal errors reach clients.** Malformed ids give 500s, and socket acks return raw database error text, in production too. | `message.repository.ts`, `chat.handler.ts` `errorMessage` | Probed (500s), Code | M12 ✓ |
| S31 | 🟡 | **Session gaps.** A session used weekly never ends. A Google-only account can be deleted from an open tab with no check. No alert for new sign-ins. The access token carries the email address, and the JWT algorithm isn't pinned. The mobile sign-in code has no PKCE, so another app claiming the same link scheme could take it. | `session.service.ts`, `user.service.ts`, `token.ts` | Code | M11 |
| S33 | 🟡 | **No trail of admin actions.** Bans leave no record of who did it or why. Admins see reporters' emails. | `user.service.ts` `setBanService` | Code | M11 |
| S34 | 🟡 | **Text left on the device.** Drafts sit in `localStorage` until sign-out, and notifications always show the message. | `draftStore.ts`, `notifications.ts` | Code | M13 ✓ |
| S35 | 🟡 | **Build pipeline.** Actions are pinned to tags, not commits. No token permissions set, no dependency audit, no secret scanning, and `main` deploys itself. | `.github/workflows/*` | Code | M12 ✓ |
| S36 | 🟡 | **Open image optimizer.** `/_next/image` fetches from any Cloudinary account, so others can use it at our cost, and it widens the Next.js image holes in S14. | `client/next.config.ts` | Code | M12 ✓ |
| S37 | 🟡 | **Data rights.** No export, no retention limits, no privacy page. Deleting an account keeps its messages and photos (the messages part is shown to the user, the photos part isn't). | `user.service.ts` | Code | M14 ✓ |

**S14, the advisories that apply to how this app runs:**
- **Next.js 16.2.1** (fixed in 16.5.1): remote code execution through the image optimizer, which this app uses with a remote host anyone can upload to (GHSA-2xp9-vwfh-vxw4, GHSA-2464-fhr4-w9xw). The second applies to glibc Linux servers; Vercel runs its own optimizer, so check its notice. Also remote code execution on **Windows-hosted** servers (GHSA-p293-qw3h-jr36). The dev machine is Windows and serves the LAN, so upgrade before opening it to the network again.
- **Socket.io stack** (engine.io, socket.io-parser, ws): several memory-exhaustion attacks. The API's socket port faces the internet directly.
- **multer and body-parser:** crash or hang from crafted requests.
- **axios, mongodb, proxy-addr:** flagged critical or high, but mostly for features not used here (Node proxies, `timeoutMS`, IPv6 trust ranges). They're fixed by the same update.

### 8.2 What's already solid
Checked and found sound, so later milestones should keep it:
- Refresh tokens are hashed, rotated, and revoke the session on reuse. Access tokens stay in memory. Logout, bans and password changes cut live sockets at once.
- Every chat, message and group route checks membership or admin rights on the server. No way was found to read a chat you're not in.
- Socket events are validated and rate limited per user. Clients can't fake system or image messages.
- Serializers list allowed fields, so password hashes, Google ids and other people's emails don't leak.
- Uploads are checked by their real bytes. Google sign-in has a real `state` check.
- Production refuses to start with weak secrets or insecure cookies. The container runs as a non-root user. No secrets were found in git history.

### 8.3 Not covered
- The live deployment and the Atlas, Upstash, Render, Vercel, Cloudinary and Google consoles (access lists, backups, two-step sign-in on those accounts).
- Whether Cloudinary strips GPS data from photos. It no longer matters: M13 removes it before the upload.
- The native app, which isn't built. `native_app_plan.md` still describes tokens in deep links, which M2 replaced; correct it before anyone builds from it.
- An outside penetration test. Worth having after M12, and needed for M15.
