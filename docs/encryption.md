# Encrypted chats

How direct chats (Milestone 15) and groups (Milestone 16) are encrypted, what that protects, and what it doesn't. Read it before changing anything in `client/lib/e2ee/`, `server/services/crypto*.ts`, `server/services/roster.service.ts` or `server/services/franking.service.ts`.

> **Status.** Built and tested, not reviewed by anyone outside the project. Until someone qualified has reviewed the key handling, don't call it "end-to-end encrypted" in public. The app says "encrypted chats" and explains what the server still sees. [What to review](#for-an-outside-review) is at the end.

## The protocol choice

**Olm and Megolm, from Matrix's `@matrix-org/matrix-sdk-crypto-wasm` (19.3.1, Apache-2.0).** Its core, vodozemac, was [audited by Least Authority](https://matrix.org/media/Least%20Authority%20-%20Matrix%20vodozemac%20Final%20Audit%20Report.pdf). The WebAssembly wrapper and the SDK layer above vodozemac are outside that audit.

The plan leaned towards MLS if the spike found a maintained browser build that could be used. It didn't (checked December 2026):

| Candidate | Why not |
|---|---|
| OpenMLS in WebAssembly | The published build is described as an experiment. |
| ts-mls | Its README says it hasn't been formally audited. |
| `@wireapp/core-crypto` (MLS) | GPL-3.0, which would apply to the whole client. |
| libsignal | AGPL, and built for Node and native apps, not browsers. |
| `@matrix-org/olm` | The deprecated predecessor of vodozemac. |

The Matrix library also brings device cross-signing, key backup, file encryption and dehydrated devices, which we would otherwise have had to design. Megolm is made for groups, so Milestone 16 builds on the same code. The cost is about 4.9 MB of WebAssembly, loaded only for people who are signed in, and forward secrecy per session rather than per message (see [Limits](#limits)).

We don't run a Matrix server. The library produces requests and takes answers; `client/lib/e2ee/engine.ts` carries them over our own API. `@scure/bip39` (MIT, audited) makes the recovery phrase.

## Keys

| Key | Made | Where the private part is |
|---|---|---|
| Device identity (Ed25519, Curve25519) | On each device | The library's IndexedDB store, encrypted with a random key. That key is wrapped by a **non-extractable** AES-GCM WebCrypto key in a second database (`vault.ts`). |
| Account identity (cross-signing: master, self-signing, user-signing) | At set-up | The same store, and on the server sealed with AES-256-GCM under a key from the recovery phrase. |
| One-time and fallback keys | On each device | The same store. The server hands out each public one-time key once. |
| Message keys (Megolm) | By the sender's device, per chat | Each device's store, and in the backup, encrypted to a public key whose private half comes from the phrase. |
| Photo keys | One per photo | Inside the encrypted message. |

**Recovery phrase.** 12 BIP39 words, 128 random bits, made on the device. HKDF-SHA256, with the account id as salt, turns it into three independent keys: backup, sealed identity, spare device. The server never receives the phrase or those keys, so nobody can reset it. The set-up screen says that losing every device and the phrase means losing the messages, before anything is turned on, and asks for two of the words back.

**Devices.** A new browser is locked until the phrase is entered. That opens the account identity, which signs the new device, and the key backup. Messages are only sent to devices signed by their owner's account identity, so the server can't add one of its own. Signing out deletes the device on the server and both databases in the browser. Devices unused for 90 days whose sign-in is over are removed.

**Spare device.** A dehydrated device collects message keys while someone is signed out everywhere. Its private part is on the server, encrypted with a key from the phrase.

**One engine per browser.** Tabs share one key store, which can't take two writers. The tab holding a Web Lock runs the engine; the others ask it over a `BroadcastChannel`, and one takes over when it closes (`service.ts`).

## Messages

1. The text becomes a payload: `{ v, id, t, text }`. `id` is the message's `clientId`.
2. A fresh random 32-byte key makes the commitment, `HMAC-SHA256(key, payload)`.
3. Payload and key are encrypted with Megolm. The server gets the ciphertext and the commitment.
4. The recipient decrypts, checks the commitment, and checks that `id` matches. A message that fails is shown as unreadable, never as text.

The id inside the encryption stops the server from passing one message off as another. Edits are new ciphertexts with new commitments. Quotes, chat list previews and notifications are decrypted on the device. Decrypted text lives in memory only; it isn't written to disk.

**Photos** are resized and redrawn in the browser (which drops location and camera details; GIFs go unchanged so they keep moving), encrypted with their own key, and stored as raw files. The server checks the size but can't check what they are, so the recipient's browser only ever shows them as JPEG, PNG, WebP or GIF.

**Reports (message franking).** The reporter's device sends the payload and key of the reported message and up to 5 before it. The server recomputes the HMAC and compares it with what the sender gave it, so a report can't be made up. This shows moderators those messages and nothing else.

**Turning it on.** A chat is encrypted when `chat.encryptedAt` is set, and that can't be undone. With `ENCRYPT_NEW_DMS` on (the default), a new direct chat starts encrypted when both people have it set up. In older chats either person can turn it on. Messages from before are labelled "Not encrypted". The server refuses readable messages in an encrypted chat, and the client remembers which chats were encrypted and with whom, so it refuses too if the server claims otherwise.

## Groups

Messages in a group work the same way, encrypted once and with the message key sent to every member's devices. What's new is deciding who the members are. The server has to know, to deliver, so it could also claim that someone is a member who isn't.

**The signed member list.** So devices don't take its word for it. They encrypt only for people on a list that an admin's device signed with their account identity (Ed25519). `client/lib/e2ee/roster.ts` has the format: the chat, a number (`epoch`), the hash of the list before it, the members with their identity keys, the admins, and the hash of the encrypted name and photo. Every change of people or admins comes with the next list.

A device takes the first list it sees of a group as it is. From then on, each one has to be the next number, name the hash of the one before, and be signed by someone who was an admin in that one, with the key they had there. The device remembers the last list it trusted, so an older or different one is noticed.

| What happens | What the app does |
|---|---|
| The server adds someone without an admin's signature | Nobody encrypts to them. Admins are asked to confirm them, members see that one has to. |
| A member's identity changes (they started over) | The same, until an admin confirms the new key. If you had verified them, you send nothing until you decide. |
| The list doesn't follow from the known one | Nothing is sent until the person has looked at the members and accepts it. |
| Someone leaves by themselves | Nobody encrypts to them from then on. An admin's app takes them off the list next time it's open. |
| Two admins change something at once | The second gets `roster_changed`, and their app looks again and signs on top. |
| The last admin leaves | Their app signs the list that names the next one. |
| The last admin deletes their account | The longest-standing member becomes admin and signs a list the others can't check, so each is asked to accept it. |

**When keys change.** Before each message the app compares the devices it's about to encrypt for with those of the last message. If they differ (someone joined, left, was removed, or added or lost a device), it makes a new message key first. So removed members can't open later messages, and new ones can't open earlier ones. Every message says which list it was encrypted for, and the server refuses it if the list has changed since; the app then encrypts it again.

**Name and photo** are encrypted with a key of their own, which people with an open invite get too, and which opens nothing else. The name and photo are encrypted again when someone new is added. The photo is stored as a raw file that only members and people invited can fetch.

**Turning it on.** With `ENCRYPT_NEW_GROUPS` on (the default), a new group starts encrypted when everyone picked is ready. If not, the app says so and starts a readable one. In older groups an admin can turn it on once every member and everyone invited has set encryption up and uses an app that knows groups. Browsers with an older app count until they've been unused for 14 days. The server then deletes the readable name and photo from the group.

## Knowing who you're talking to

Each pair has a 60-digit security number made from both account identities. Comparing it in person or on a call and pressing "They match" signs the other person's identity.

If someone's identity changes, which happens when they start over, the chat gets a notice and the other person sees a warning. If they had verified the old number, nothing more is sent until they choose "Send anyway".

## Chats that aren't end-to-end encrypted

Their text is still never stored in the open. `server/utils/messageBox.ts` seals it with AES-256-GCM before it's saved (the message's `sealed` flag says so), and the copies a report keeps are sealed the same way. This is encryption at rest, not end to end: the server holds the key, so it can open these messages. That's deliberate. Admins can read any such chat for moderation, reported or not (`server/services/adminChat.service.ts`). They need two-step sign-in and a reason, and every look goes in the append-only moderation log before anything is shown. End-to-end encrypted messages stay unreadable to them; a report is still the only way to see one.

The key is `MESSAGE_ENCRYPTION_KEY`, or one derived from `TWO_FACTOR_ENCRYPTION_KEY` when that's unset. Each sealed value names its key, so when the key changes, the old one goes in `MESSAGE_ENCRYPTION_PREVIOUS_KEYS` and older messages still open. A message that can't be opened shows as "This message can't be shown right now" and is logged. Messages from before sealing are read as they are until `npm run migrate:seal-messages -- --apply` seals them.

Not sealed: photos' placeholder text, system notices ("Ana added Ben", and group names in unencrypted groups), and chat names. Those are metadata, like the list below.

## What the server still sees

- Who writes to whom, when, how often, and roughly how long each message or photo is.
- Reactions, read receipts, typing, replies (which message, not its text), edits, deletions and disappearing timers.
- Which devices someone has, their public keys, and who has set encryption up.
- Who is in a group, who is invited, who the admins are, and every change of that. System messages ("Ana added Ben") stay readable. So do the names in ones about renaming from before the group was encrypted.
- Everything in chats and groups that aren't end-to-end encrypted, and messages from before they were. It stores their text sealed, but holds the key ([above](#chats-that-arent-end-to-end-encrypted)).

## Limits

- **We deliver the code.** A hacked server could send a web app that leaks keys. The Content Security Policy, pinned dependencies and having no third-party scripts lower that risk; only an app installed another way removes it.
- **A script running in the page can use the keys** while it runs, though it can't copy the wrapping key out. That's why the policy allows WebAssembly (`'wasm-unsafe-eval'`) but not `'unsafe-eval'`.
- **Someone who gets a message key can read that session from there on.** Keys are replaced regularly, but the backup keeps old ones, so whoever has the phrase can read the whole history.
- **The first contact trusts the server** for the other person's identity, until the numbers are compared.
- **The first look at a group trusts the server** for its member list, as with identities. Compare security numbers, and look at who is in the group.
- **The server can hold back a newer member list**, or show two halves of a group different ones that an admin signed. Someone who was just removed could then get messages from a device that wasn't told. Devices don't compare lists with each other yet.
- **An admin's device is trusted.** Whoever controls one can add people. Everyone sees that in the chat, unless the server hides it too.
- **An edit can be rolled back.** The server could show an earlier version of a message that was edited. It can't make up a version.
- **Replays** of a ciphertext under another message are refused by the id check. The engine's own record of what it has shown lasts until the page reloads.
- **After restoring from the backup, the sender can't be proven** for those older messages. They carry a "Sender can't be confirmed" mark.
- **What was remembered is lost with the browser's data.** Signing out clears the record of which chats were encrypted; it's rebuilt from the server at the next sign-in.
- **Unsent drafts are readable on the device.** They stay in the browser's local storage for up to a week, or until sign-out, as in any other chat.
- **No search by the server**, and none on the device yet.
- **It needs https or localhost.** Testing from a phone over plain http on the LAN doesn't work; use a development certificate.

## How it's tested

| What | Where |
|---|---|
| Phrase, key derivation and commitment against published vectors and Node's own crypto | `client/lib/e2ee/vectors.test.ts` |
| Two devices each, lost, reordered and repeated messages, a lying server, key changes, recovery | `client/lib/e2ee/engine.test.ts` |
| Storage between visits, several tabs, phrase changed elsewhere, starting over | `client/lib/e2ee/service.test.ts` |
| The real client engine against the real API, including a search of the whole database and the logs for the text | `server/test/integration/encryption.e2ee.test.ts` |
| Groups: joining, leaving and removing with three and more devices, online and offline, two admins at once, a server that adds listeners or forges, edits and rolls back lists, 50 members | `client/lib/e2ee/groups.test.ts` |
| The same engine with groups on the real API, including the search for the text, photo and name | `server/test/integration/groups.e2ee.test.ts` |
| Two people, and a group of four, in real browsers under the enforced policy | `client/e2e/encryption.spec.ts` |

The library's own test vectors run in its own project; we don't repeat them.

## For an outside review

In order of how much depends on it:

1. `client/lib/e2ee/engine.ts`: which devices get keys, when a changed identity blocks sending, how recovery works.
2. `client/lib/e2ee/roster.ts` and `groups.ts`: which member lists are trusted, and when message keys change. The signed list is ours, not the library's.
3. `client/lib/e2ee/recovery.ts` and `vault.ts`: key derivation, sealing, and what's stored in the browser.
4. `client/lib/e2ee/payload.ts` and `server/services/franking.service.ts`: the commitment. This is ours, not the library's.
5. `client/lib/encryption.ts`: refusing to go back to readable messages.
6. `server/services/crypto.service.ts`: who may read and replace which keys, and the fresh sign-in needed to set up or start over.
