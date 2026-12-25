# Deploying Chat2vent

How the app runs on public hosts, how to set it up the first time, and what to do on every release.

## Topology

```
browser ──https──▶ Vercel (client/, Next.js)
   │                 └─ /api/* rewrite ──https──▶ Render (server/, Express + Socket.io)
   │                                                 ├─▶ MongoDB Atlas
   └──wss── socket, token in the handshake ─────────▶ └─▶ Upstash Redis (cache, presence,
                                                          rate buckets, Socket.io adapter)
```

- **Web app on Vercel.** Every REST call goes to `/api/*` on the web app's own domain, and Next rewrites it to the API. The auth cookies (refresh token, session hint, OAuth state) are first-party, so `SameSite=Lax` works and no third-party cookie rules apply.
- **API + Socket.io on Render**, as a Docker web service (`server/Dockerfile`, `render.yaml`). The socket connects straight to the API host and authenticates with the access token, not a cookie.
- **MongoDB Atlas** and **Upstash Redis.** The Socket.io adapter needs pub/sub, so use Upstash's TCP URL (`rediss://…`), not its REST URL.

The Dockerfile works on any host that runs containers and supports WebSockets (Fly, Railway, a VM). Only `render.yaml` is Render-specific.

## Environments

| | Local | Staging | Production |
|---|---|---|---|
| Web | `npm run dev` (:3000) | Vercel preview or a staging project | Vercel production |
| API | `npm run dev` (:5000) | Render service `chat2vent-api-staging` | Render service `chat2vent-api` |
| Mongo | docker (`chatapp`) | Atlas DB `chat2vent_staging` | Atlas DB `chat2vent` |
| Redis | docker | its own Upstash database | its own Upstash database |
| Settings | `server/.env`, `client/.env.local` | host secret stores | host secret stores |
| Template | `.env.example` | `.env.production.example` | `.env.production.example` |

Staging and production share nothing: separate databases, Redis, JWT secret and origins. A shared Redis would mix presence and rate limits across both.

`server/test/unit/envExample.test.ts` fails when the server reads a variable that `.env.example` or `.env.production.example` doesn't list, so the templates stay in sync with the code.

### Guards

- In production the API refuses to start, and lists what to fix, when the JWT secret is short or a placeholder, `CLIENT_URL` or an allowed web origin isn't public `https://`, cookies aren't secure, `TRUST_PROXY=true`, `SOCKET_TRUST_PROXY=true`, the socket handshake limit is off, `WEB_PROXY_SECRET` is missing, short or the same as the JWT secret, or the Google callback isn't public `https://` (`server/utils/productionConfig.ts`). It also refuses `UPLOAD_DRIVER=memory`.
- A Vercel production or preview build fails when `API_PROXY_TARGET` or `NEXT_PUBLIC_SOCKET_URL` is missing, isn't `https://`, or points at localhost, when `WEB_PROXY_SECRET` is missing or short, or when `CLOUDINARY_CLOUD_NAME` is missing (`client/next.config.ts`).
- The API answers `/api/*` only when the request carries `WEB_PROXY_SECRET`, which the web app's `proxy.ts` adds. Calling the API host directly returns 403, so nobody can make up the IP address the rate limits see. `/health` and the socket stay open. A native app has to use the web app's `/api` address too.

## First deploy

### 1. MongoDB Atlas
1. Create a cluster (M0 is enough for a demo; M10+ for real use, which adds backups, see below).
2. Add a database user with `readWrite` on `chat2vent` (and a second one for `chat2vent_staging`).
3. Network access: allow the outbound IP ranges Render lists for the service's region (the service's Connect → Outbound tab). If you'd rather not track them, `0.0.0.0/0` works and leaves the database user's password as the only guard, so make it long and random.
4. Copy the `mongodb+srv://` string and add the database name: `…mongodb.net/chat2vent?retryWrites=true&w=majority`.

### 2. Upstash Redis
Create one database per environment, in the region closest to the Render service. Copy the **TCP** URL (`rediss://default:<password>@<host>.upstash.io:6379`). Leave `REDIS_TOKEN` empty.

### 3. Mailjet (required)
The API won't start in production without it, and nobody can sign in with a password until they've opened the verification link it sends.
1. Create an API key and secret (Account settings → API keys).
2. Validate a sender: one address is enough to start. For real use validate a whole domain with its SPF and DKIM records, since mail sent from a free address such as Gmail often lands in spam.
3. Check it from `server/` with those values in your `.env`: `npm run mail:test -- you@example.com`.

### 4. API on Render
1. New → Blueprint, pick this repository. Render reads `render.yaml`, generates `JWT_ACCESS_SECRET` and asks for the values marked `sync: false`.
2. `WEB_PROXY_SECRET`: make one with `openssl rand -base64 48` and keep it for step 5. `MONGODB_URI`, `REDIS_URL` from steps 1–2. `CLIENT_URL` is the web app's origin. If you don't know it yet, enter the Vercel project's expected `https://<project>.vercel.app` and fix it after step 5. No trailing slash. `MAILJET_API_KEY`, `MAILJET_API_SECRET` and `MAIL_FROM_EMAIL` come from step 3. Leave `CORS_ORIGINS` empty unless a second domain serves the web app.
3. Optional features stay off until their keys are set: Google (`GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`) and Cloudinary (`CLOUDINARY_*`).
4. Deploy. `https://<service>.onrender.com/health` should return `{"status":"OK",…}` with `mongo` and `redis` `up`. If the service won't start, the log lists the config problems.

For staging, apply the Blueprint a second time and rename the service, or duplicate the service in the dashboard, with staging values.

### 5. Web app on Vercel
1. Import the repository, set **Root Directory** to `client`. The framework is detected as Next.js.
2. Environment variables (Production, and Preview with the staging API):
   - `API_PROXY_TARGET` = `https://<service>.onrender.com` (no `/api`, no trailing slash)
   - `NEXT_PUBLIC_SOCKET_URL` = the same origin
   - `WEB_PROXY_SECRET` = the same value as on the API. Never give it a `NEXT_PUBLIC_` name
   - `CLOUDINARY_CLOUD_NAME` = the same value as on the API, or `none` if photo uploads are off. The web app loads avatars from this cloud only; message photos come through the API
   - leave `NEXT_PUBLIC_API_URL` unset, so the browser uses the same-origin `/api` rewrite
3. Deploy, then make sure the API's `CLIENT_URL` is exactly this origin (scheme and host, no path).

### 6. Google sign-in (optional)
In the Google Cloud console, add the authorized redirect URI `https://<web app>/api/auth/google/callback` (through the web app, so the session cookie is first-party), and `https://<web app>` as an authorized JavaScript origin. Set `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET` on the API. `GOOGLE_CALLBACK_URL` defaults to the right value from `CLIENT_URL`.

### 7. Check the proxy hop count
Rate limits key on the client IP, which Express reads from `X-Forwarded-For` according to `TRUST_PROXY`. Behind Vercel's rewrite and Render's proxy that's normally `2`. If it's wrong, every visitor shares the proxy's address and one busy minute locks everyone out of sign-up.

1. Set `LOG_CLIENT_IP=true` on the API and redeploy.
2. Load the app and sign in. The API's request log lines now carry `ip` and `forwardedFor`.
3. `ip` must be your own public address. If it's a Vercel or Render address, lower or raise `TRUST_PROXY` by one and check again.
4. Sockets connect to Render directly, so they pass one proxy fewer: `SOCKET_TRUST_PROXY`, normally `1`. Look for the `Socket handshake` log lines and check their `ip` the same way. If it's too low, everyone shares one handshake limit; if it's too high, a client can make up its address.
5. Remove `LOG_CLIENT_IP`: an IP is personal data and doesn't belong in routine logs.

### 8. Scripts to run
A new, empty database needs none of the data migrations: they only repair data from older versions. Run one, to confirm the indexes:

```
npm run migrate:indexes:prod                # expect "All indexes match the schemas."
npm run migrate:indexes:prod -- --apply     # only if it lists changes
```

That's in a Render shell. The free plan has no shell, so there run `npm run migrate:indexes` in `server/` on your own machine, with `MONGODB_URI` set to the production database for that terminal only, and your IP address allowed in Atlas.

### 9. First admin
There's no script for it. Sign up in the app and verify the email, then in Atlas (Browse Collections → `users`) change your document's `role` to `"admin"`. Turn on two-step sign-in in Settings: the moderation pages (`/admin/reports`) refuse admins without it.

### Demo data
`npm run seed:demo` doesn't work against a hosted deploy: new accounts there must open an emailed link before they can sign in, and the demo addresses can't receive one.

## Release checklist

Merges to `main` deploy both apps automatically (Vercel and Render auto-deploy). For a release that changes the data model, deploy to staging first.

**Before**
- [ ] CI is green on the merge commit (Server, Client, Secret scan, E2E).
- [ ] New settings are in the host secret stores for both environments (compare with `.env.production.example`).

- [ ] **Milestone 10 only:** set `WEB_PROXY_SECRET` on Vercel and let the web app deploy *before* the API gets it. The new API refuses every call from a web app that doesn't send it. The other way round is harmless.

- [ ] **Milestone 11 only:** `TWO_FACTOR_ENCRYPTION_KEY` is set (Render generates it; never change it afterwards, or saved two-step secrets stop opening). After the deploy, each admin turns on two-step in Settings: admin routes refuse admins without it.

- [ ] **Milestone 12 only:**
  - Set `CLOUDINARY_CLOUD_NAME` on Vercel (Production and Preview) *before* merging, or the build fails.
  - Set `SOCKET_TRUST_PROXY=1` on the API (`render.yaml` has it), then check it as in step 7 above.
  - The Content Security Policy is enforced from the first build. To watch it first, set `CSP_REPORT_ONLY=true` on Vercel and redeploy: browsers then log violations to their console and block nothing. Go through sign-in (Google too), a chat with photos, and Settings, then remove the variable and redeploy.
  - Deploy the web app before the API, or together. An open tab from before this release keeps working only if its WebSocket connects, since long-polling is gone; reloading the page fixes one that can't.

- [ ] **Milestone 13 only:**
  - Deploy the API and the web app together. An open tab from before this release can't show new photos until it's reloaded.
  - Right after the deploy, run `migrate:indexes` (search still matches parts of email addresses until it has run), then `migrate:photos`. Photos not moved yet keep showing, but their old public links keep working too.
  - Photos of messages that were deleted before this release are still public in Cloudinary, and nothing in the database points at them any more. After `migrate:photos` has moved everything, what's left as type `upload` in the `chat-app/messages` folder is those, plus any the script listed as shared or failed. Deal with the listed ones first, then delete the rest by hand in the Cloudinary console.
  - Photos now pass through the API, so watch its outgoing traffic.

- [ ] **Milestone 14 only:**
  - Deploy the API and the web app together. Old tabs keep working, but show deletions for you only after a reload.
  - Right after the deploy, run `migrate:indexes`: it builds the TTL index on `messages.expiresAt` (the safety net for disappearing messages), `image.publicId`, the report evidence indexes and the `photodeletions` collection.
  - Set `SWEEP_INTERVAL_MS` if 30 seconds doesn't suit; never set `SHORT_TIMERS` in production (it's ignored there anyway).
  - Photos deleted before this release that M13 left behind still need the clean-up described above.

- [ ] **Milestone 15 only:**
  - Deploy the API and the web app together. A tab from before this release shows encrypted messages as empty until it's reloaded.
  - Right after the deploy, run `migrate:indexes`: it builds the indexes of the `crypto*` collections, including the one that deletes undelivered keys after 90 days.
  - `ENCRYPT_NEW_DMS` is on by default: a new DM starts encrypted when both people have set it up. Set it to `off` to let people turn it on chat by chat first.
  - The web app must be served over https, and its Content Security Policy needs `'wasm-unsafe-eval'`. If a proxy or host sets its own policy, add it there too.
  - Database backups now hold the only copy of people's key backups. Losing the `crypto*` collections makes encrypted history unreadable for anyone who signs in on a new device.
  - Don't advertise it as "end-to-end encrypted" until the key handling has had an outside review ([encryption.md](encryption.md)).

- [ ] **Milestone 16 only:**
  - Deploy the API and the web app together. An older tab says so itself when it's used to change an encrypted group, and shows no messages there until it's reloaded.
  - Right after the deploy, run `migrate:indexes`: it builds the index of the `grouprosters` collection that keeps two admins from signing the same change twice.
  - `ENCRYPT_NEW_GROUPS` is on by default: a new group starts encrypted when everyone picked is ready for it. Set it to `off` to let admins turn it on group by group first.
  - A group can switch over once every member has opened the new web app. Browsers that haven't been used for 14 days aren't waited for.
  - Back up `grouprosters` together with `chats`. If a restore brings back older member lists than people's devices have seen, those devices stop sending until each person confirms the list.

**Migrations.** Run them in a Render shell (or `docker run` of the image) against the environment's database. Every script is a dry run unless given `--apply`, and is safe to re-run.

| Order | Command | When it's needed |
|---|---|---|
| 1 | `npm run migrate:direct-keys:prod` then `-- --apply` | Once, for databases with DMs from before Milestone 5. Gives each DM its `directKey`. Duplicate DMs are listed for a person to merge, not changed. |
| 2 | `npm run migrate:indexes:prod` then `-- --apply` | Every release that changes an index. Creates missing indexes (the sessions TTL index, chat-member read state, the DM unique key) and drops replaced ones, which the app's startup never does. |
| 3 | `npm run migrate:legacy-tokens:prod` then `-- --apply` | Once, for databases from before Milestone 2. Removes plaintext refresh tokens from user documents. Those users sign in once more. |
| 4 | `npm run migrate:avatars:prod` then `-- --apply` | Once, for databases from before Milestone 10, after the new version is live. Clears avatars that point at other people's servers, and stores the Cloudinary id of our own uploads so they're deleted when replaced. Lists photos used by several profiles for a person to check. |
| 5 | `npm run migrate:photos:prod` then `-- --apply` | Once, for databases from before Milestone 13, after the new version is live. Makes message photos private in Cloudinary, so their old public links stop working. Lists photos used by messages from different people and photos on other servers, and leaves those alone. |

For Milestone 10, step 2 also replaces the Google id index with a unique one. It stops with a duplicate key error if two accounts share a Google login; merge those by hand first.

Nothing needs a migration for unread counts: chat-member read state (`lastReadAt`, `lastDeliveredAt`) is created as people read chats, and older chats fall back to each message's `readBy`.

**After**
- [ ] `GET /health` on the API returns 200 with Mongo and Redis `up`.
- [ ] Staging smoke: Actions → *Staging smoke* → Run workflow (the URL defaults to the `STAGING_URL` repository variable). **Known limit:** the two direct-message journeys read verification links from a test-only mailbox (`NODE_ENV=test`), so they fail against a hosted deploy; the other four can pass. Check a live DM by hand instead. Locally: `E2E_BASE_URL=https://<staging web> npm run test:e2e:smoke` in `client/`. It runs the `@smoke` journeys: sign-in page, the signed-out redirect, a wrong password, a live DM between two people (typing, presence, receipts), and reply, react and delete. Each run signs up a few `@e2e.test` users on that deploy.
- [ ] Sign in on production by hand, send a message from two browsers, and check the socket stays connected for more than 15 minutes (one access-token lifetime).

**Rollback.** Redeploy the previous build from the Render and Vercel dashboards. Migrations above only add fields and indexes or remove dead data, so the previous build runs against a migrated database. Don't roll the web app back past Milestone 10 while the API stays on it: the older web app doesn't send `WEB_PROXY_SECRET`, so every API call would fail. Roll back the API first. An API from before Milestone 13 can't show photos sent since, or moved by `migrate:photos`, and it ignores privacy settings, so prefer fixing forward. Versions from before Milestone 15 can't show encrypted messages and would let people send readable ones into encrypted chats, so don't roll back past it once anyone has turned encryption on. The same goes for Milestone 16 and encrypted groups.

## Backups and retention

- **Backups.** Atlas M10 and larger take continuous cloud backups with point-in-time restore; turn them on and keep at least 7 days. M0/M2/M5 have no backups: take a nightly `mongodump --uri "$MONGODB_URI" --gzip --archive=chat2vent-$(date +%F).gz` from a scheduled job and keep the files outside Atlas (14 dailies, 8 weeklies). Restore into a scratch database once to know it works.
- **Redis** holds nothing that needs a backup: profile cache, presence, rate-limit buckets and Socket.io pub/sub all rebuild themselves.
- **Uploads** live in Cloudinary. Replaced or deleted avatars are removed there. Message photos are private there (type `authenticated`) and are deleted with their message, or when it disappears, through a queue in Mongo (`photodeletions`) that retries a failed deletion with backoff, from a minute up to every 6 hours. A photo copied into an open report's evidence is kept until that evidence goes.
- **What the database expires by itself.** Sessions are removed by a TTL index when they expire (7 days idle by default, `JWT_REFRESH_EXPIRES_IN`). One-time sign-in codes for the native app live in Redis for 60 seconds.
- **What it deletes on a timer (Milestone 14).** Disappearing messages are deleted by the sweeper (`SWEEP_INTERVAL_MS`, one instance at a time through a Redis lock), photos included; a TTL index deletes any it missed an hour after expiry. Report evidence (a copy of the reported message and the 5 before it) is deleted 90 days after the report is resolved or dismissed.
- **What it keeps.** Messages (deleted ones as tombstones with the content cleared), chats, reports (without their evidence once it expires), the moderation log and deleted accounts (anonymised as "Deleted account" so conversations stay intact) are kept with no time limit. Someone deleting their account can choose to delete everything they sent too. The privacy page (`/privacy`) says all this to users; keep it in step.
- **Logs.** Request logs carry a request id, path, status and user id, but not IPs unless `LOG_CLIENT_IP` is on. Keep host log retention short.

## Scaling past one API instance

One instance handles the baseline from Milestone 5 (200 sockets, about 16 msg/s, p95 under 50 ms). Nothing in the app stands in the way of a second one:

- **Sockets** use WebSocket only, so no sticky sessions are needed. The Redis adapter carries events between instances.
- **Every limit is counted in Redis**: HTTP limits, per-user action limits, upload quotas, sockets per user, and sign-in failures. While Redis is unreachable each instance falls back to its own small in-memory limits.
- In-memory uploads (`UPLOAD_DRIVER=memory`) are refused in production, so uploads are fine on several instances.

## Known gaps

- **Vercel previews.** A preview build has its own `*.vercel.app` origin. REST calls work through the rewrite, but Google sign-in returns to `CLIENT_URL`. WebSocket connections work.
- Making the CI checks required for merge is a branch-protection setting on `main` (see Milestone 7).
- **Styles in the CSP.** `style-src` still allows inline styles, because React style attributes and two UI libraries need them. Injected CSS isn't contained the way scripts are.
- **Secret scanning runs after the push.** The *Secret scan* job reads the whole history, but this repository is public: a secret that reaches GitHub is already out and must be replaced. Turn on GitHub's push protection (Settings → Code security) to stop it earlier.
