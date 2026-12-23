/* eslint-disable no-console -- a CLI script that reports to the terminal */
/**
 * Load smoke test (Milestone 5): many sockets, a steady message rate, and
 * the latencies that come out. A baseline to compare against, not a gate.
 *
 *   # API running (npm run dev) against the docker-compose Mongo + Redis, then:
 *   npx tsx scripts/load-smoke.ts                       # 200 sockets, 20 msg/s, 30 s
 *   npx tsx scripts/load-smoke.ts --sockets 500 --rate 50 --seconds 60
 *   npx tsx scripts/load-smoke.ts --url http://localhost:5000 --cleanup
 *
 * Users are seeded straight into the database (MONGODB_URI from .env), so
 * the signup rate limit doesn't get in the way. They're named
 * loadtest-<n>@loadtest.invalid and reused between runs; --cleanup deletes
 * them and their chats and messages afterwards.
 *
 * Users are paired into direct chats; with --group 50 they share encrypted groups of that
 * size instead (M16), and send what looks like ciphertext to the server. Each tick, a random user sends a
 * message; we time the ack (sender → saved) and the arrival of
 * message:new at everyone else (sender → recipient).
 *
 * Every socket comes from one address, so start the API with
 * SOCKET_HANDSHAKES_PER_MINUTE=0 or its handshake limit refuses most of them.
 *
 * Never point this at production.
 */
import { randomBytes } from "node:crypto";
import mongoose from "mongoose";
import { io as ioClient, type Socket } from "socket.io-client";
import { connectDB } from "../config/db.ts";
import { env } from "../config/env.ts";
import { User } from "../models/user.model.ts";
import { Chat } from "../models/chat.model.ts";
import { Message } from "../models/message.model.ts";
import { Session } from "../models/session.model.ts";
import { ChatMemberState } from "../models/chatMemberState.model.ts";
import { createSession } from "../services/session.service.ts";
import { getOrCreateDirectChatService } from "../services/chat.service.ts";
import type { IUser, NewMessagePayload, SendMessageAck } from "../types/index.ts";

// ─── Options ──────────────────────────────────────────────────────────────────

const arg = (name: string, fallback: string): string => {
  const i = process.argv.indexOf(`--${name}`);
  return i !== -1 && process.argv[i + 1] ? process.argv[i + 1] : fallback;
};

const SOCKETS = Number(arg("sockets", "200"));
const RATE = Number(arg("rate", "20")); // messages per second, across everyone
const SECONDS = Number(arg("seconds", "30"));
const GROUP = Number(arg("group", "0")); // members per group; 0 = direct chats
const URL = arg("url", `http://localhost:${env.port}`);
const CLEANUP = process.argv.includes("--cleanup");
const EMAIL_DOMAIN = "loadtest.invalid";

if (env.nodeEnv === "production") {
  console.error("Refusing to run a load test with NODE_ENV=production");
  process.exit(1);
}
const SIZE = GROUP || 2;
if (SIZE < 2 || SIZE > 50 || SOCKETS < SIZE || SOCKETS % SIZE !== 0) {
  console.error("--sockets must be a multiple of --group (2 to 50), or even without it");
  process.exit(1);
}

// ─── Stats ────────────────────────────────────────────────────────────────────

const percentile = (sorted: number[], p: number): number =>
  sorted.length ? sorted[Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length))] : NaN;

const summarise = (label: string, samples: number[]) => {
  const s = [...samples].sort((a, b) => a - b);
  const fmt = (n: number) => (Number.isNaN(n) ? "-" : `${n.toFixed(0)}ms`);
  console.log(
    `${label.padEnd(18)} n=${String(s.length).padEnd(6)} p50=${fmt(percentile(s, 50)).padEnd(7)}` +
      ` p95=${fmt(percentile(s, 95)).padEnd(7)} p99=${fmt(percentile(s, 99)).padEnd(7)}` +
      ` max=${fmt(s[s.length - 1] ?? NaN)}`,
  );
};

// ─── Setup ────────────────────────────────────────────────────────────────────

const seedUsers = async (count: number): Promise<IUser[]> => {
  const users: IUser[] = [];
  for (let i = 0; i < count; i++) {
    const email = `loadtest-${i}@${EMAIL_DOMAIN}`;
    const user = await User.findOneAndUpdate(
      { email },
      { $setOnInsert: { name: `Load ${i}`, email } },
      { upsert: true, returnDocument: "after" },
    ).exec();
    users.push(user as IUser);
  }
  return users;
};

/** An encrypted group, straight in the database: signing its list is the app's work, not ours */
const seedGroup = async (members: IUser[]): Promise<string> => {
  const ids = members.map((m) => m._id);
  const chat = await Chat.create({
    type: "group",
    members: ids,
    admins: [ids[0]],
    createdBy: ids[0],
    encryptedAt: new Date(),
    epoch: 1,
  });
  return chat._id.toString();
};

/** The size and shape of a short encrypted message */
const sealed = () => ({
  ciphertext: JSON.stringify({
    algorithm: "m.megolm.v1.aes-sha2",
    ciphertext: randomBytes(300).toString("base64"),
    session_id: randomBytes(33).toString("base64"),
  }),
  commitment: randomBytes(32).toString("base64"),
});

const connect = (token: string): Promise<Socket> =>
  new Promise((resolve, reject) => {
    const socket = ioClient(URL, {
      auth: { token },
      transports: ["websocket"],
      reconnection: false,
      timeout: 10_000,
    });
    socket.once("presence:snapshot", () => resolve(socket));
    socket.once("connect_error", reject);
  });

const cleanup = async () => {
  const users = await User.find({ email: new RegExp(`@${EMAIL_DOMAIN}$`) }).select("_id");
  const ids = users.map((u) => u._id);
  const chats = await Chat.find({ members: { $in: ids } }).select("_id");
  const chatIds = chats.map((c) => c._id);
  await Promise.all([
    Message.deleteMany({ chat: { $in: chatIds } }),
    ChatMemberState.deleteMany({ chat: { $in: chatIds } }),
    Session.deleteMany({ user: { $in: ids } }),
  ]);
  await Chat.deleteMany({ _id: { $in: chatIds } });
  await User.deleteMany({ _id: { $in: ids } });
  console.log(`Cleaned up ${ids.length} users and ${chatIds.length} chats`);
};

// ─── Run ──────────────────────────────────────────────────────────────────────

const run = async () => {
  await connectDB();
  console.log(`Target ${URL}: ${SOCKETS} sockets, ${RATE} msg/s for ${SECONDS}s`);

  const users = await seedUsers(SOCKETS);
  // Who can send where: the sockets from `first` on, SIZE of them
  const rooms: { first: number; chatId: string }[] = [];
  for (let i = 0; i < SOCKETS; i += SIZE) {
    if (GROUP) {
      rooms.push({ first: i, chatId: await seedGroup(users.slice(i, i + SIZE)) });
      continue;
    }
    const { chat } = await getOrCreateDirectChatService({
      currentUserId: users[i]._id.toString(),
      targetUserId: users[i + 1]._id.toString(),
      // An ordinary chat, not a request with a message limit
      matched: true,
    });
    rooms.push({ first: i, chatId: chat._id });
  }

  const tokens = await Promise.all(
    users.map(
      async (u) =>
        (await createSession(u, { platform: "web", userAgent: "load-smoke", ip: "127.0.0.1" }))
          .accessToken,
    ),
  );

  const connectStart = Date.now();
  const connectTimes: number[] = [];
  const sockets: Socket[] = [];
  // In batches, so the handshake burst itself doesn't dominate the numbers
  for (let i = 0; i < tokens.length; i += 25) {
    const batch = await Promise.all(
      tokens.slice(i, i + 25).map(async (t) => {
        const t0 = Date.now();
        const s = await connect(t);
        connectTimes.push(Date.now() - t0);
        return s;
      }),
    );
    sockets.push(...batch);
  }
  console.log(`Connected ${sockets.length} sockets in ${Date.now() - connectStart}ms`);

  const sentAt = new Map<string, number>();
  const ackTimes: number[] = [];
  const deliveryTimes: number[] = [];
  let failures = 0;
  let rateLimited = 0;

  sockets.forEach((s, i) => {
    const me = users[i]._id.toString();
    s.on("message:new", (m: NewMessagePayload) => {
      // Only count arrival at the recipient (the sender's tabs get a copy too)
      const t0 = m.clientId ? sentAt.get(m.clientId) : undefined;
      if (t0 !== undefined && m.sender._id !== me) deliveryTimes.push(Date.now() - t0);
    });
  });

  let seq = 0;
  const interval = 1000 / RATE;
  const end = Date.now() + SECONDS * 1000;
  await new Promise<void>((resolve) => {
    const tick = setInterval(() => {
      if (Date.now() >= end) {
        clearInterval(tick);
        return resolve();
      }
      const room = rooms[Math.floor(Math.random() * rooms.length)];
      const from = room.first + Math.floor(Math.random() * SIZE);
      const clientId = `load_${process.pid}_${seq++}`;
      const t0 = Date.now();
      sentAt.set(clientId, t0);
      sockets[from].timeout(10_000).emit(
        "message:send",
        {
          chatId: room.chatId,
          clientId,
          ...(GROUP ? { encrypted: sealed(), epoch: 1 } : { content: `load ${seq}` }),
        },
        (err: Error | null, res: SendMessageAck) => {
          if (err || !res.ok) {
            failures++;
            if (!err && !res.ok && /too fast/i.test(res.error)) rateLimited++;
            return;
          }
          ackTimes.push(Date.now() - t0);
        },
      );
    }, interval);
  });

  // Let the last messages land
  await new Promise((r) => setTimeout(r, 2000));

  console.log("");
  summarise("connect", connectTimes);
  summarise("send → ack", ackTimes);
  summarise("send → recipient", deliveryTimes);
  console.log(
    `sent=${seq} acked=${ackTimes.length} failed=${failures} (rate limited ${rateLimited})` +
      ` delivered=${deliveryTimes.length} of ${ackTimes.length * (SIZE - 1)}`,
  );

  sockets.forEach((s) => s.close());
  if (CLEANUP) await cleanup();
  await mongoose.disconnect();
  const missing = ackTimes.length * (SIZE - 1) - deliveryTimes.length;
  process.exit(failures > seq * 0.01 || (GROUP && missing > 0) ? 1 : 0);
};

run().catch(async (err) => {
  console.error(err);
  await mongoose.disconnect();
  process.exit(1);
});
