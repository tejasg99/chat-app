/* eslint-disable no-console -- a CLI script that reports to the terminal */
/**
 * Seeds a few demo users, a DM and a group with a short history, through the
 * running API. Used for screenshots and visual checks locally, and for a demo
 * workspace on staging.
 *
 *   npm run seed:demo                      # API at http://localhost:5000
 *   API_URL=http://host:5000 npm run seed:demo
 *
 * Against anything but localhost it needs SEED_DEMO_PASSWORD, so a public
 * deploy never gets accounts with the well-known local password:
 *
 *   API_URL=https://staging.example.com SEED_DEMO_PASSWORD=... npm run seed:demo
 *
 * Re-running is safe: existing users log in instead of signing up, and the
 * DM is reused. The group and messages are added again each run.
 */
const API_BASE = (process.env.API_URL ?? "http://localhost:5000").replace(/\/+$/, "");
const API = `${API_BASE}/api`;
const isLocal = /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/.test(API_BASE);

// The fixed password is for local use only; anywhere else it must come from the environment
const DEMO_PASSWORD = process.env.SEED_DEMO_PASSWORD || (isLocal ? "demo-pass-2026" : "");
if (!DEMO_PASSWORD) {
  console.error(
    `Refusing to seed ${API_BASE} with the local demo password. Set SEED_DEMO_PASSWORD.`,
  );
  process.exit(1);
}
if (DEMO_PASSWORD.length < 12 && !isLocal) {
  console.error("SEED_DEMO_PASSWORD must be at least 12 characters for a hosted deploy.");
  process.exit(1);
}

const PEOPLE = [
  { key: "maya", name: "Maya Fernandes", email: "maya@demo.local" },
  { key: "arjun", name: "Arjun Mehta", email: "arjun@demo.local" },
  { key: "lena", name: "Lena Hoffmann", email: "lena@demo.local" },
  { key: "sam", name: "Sam Okafor", email: "sam@demo.local" },
] as const;

type Key = (typeof PEOPLE)[number]["key"];
interface Session {
  id: string;
  token: string;
}

async function call<T>(path: string, init: RequestInit & { token?: string } = {}): Promise<T> {
  const res = await fetch(`${API}${path}`, {
    ...init,
    headers: {
      "Content-Type": "application/json",
      ...(init.token ? { Authorization: `Bearer ${init.token}` } : {}),
    },
  });
  const body = (await res.json().catch(() => ({}))) as { data?: T; message?: string };
  if (!res.ok)
    throw new Error(`${init.method ?? "GET"} ${path} → ${res.status} ${body.message ?? ""}`);
  return body.data as T;
}

async function signIn(p: (typeof PEOPLE)[number]): Promise<Session> {
  type Auth = { user: { _id: string }; accessToken: string };
  let data: Auth;
  try {
    data = await call<Auth>("/auth/signup", {
      method: "POST",
      body: JSON.stringify({ name: p.name, email: p.email, password: DEMO_PASSWORD }),
    });
  } catch {
    data = await call<Auth>("/auth/login", {
      method: "POST",
      body: JSON.stringify({ email: p.email, password: DEMO_PASSWORD }),
    });
  }
  return { id: data.user._id, token: data.accessToken };
}

async function main(): Promise<void> {
  const s = {} as Record<Key, Session>;
  for (const p of PEOPLE) s[p.key] = await signIn(p);

  const send = async (chatId: string, from: Key, content: string, replyTo?: string) =>
    call<{ _id: string }>(`/chats/${chatId}/messages`, {
      method: "POST",
      token: s[from].token,
      body: JSON.stringify({ content, ...(replyTo ? { replyTo } : {}) }),
    });
  const react = (messageId: string, from: Key, emoji: string) =>
    call(`/messages/${messageId}/reactions`, {
      method: "POST",
      token: s[from].token,
      body: JSON.stringify({ emoji }),
    });

  // Group first, so the DM ends up on top of Maya's list
  const group = await call<{ _id: string }>("/chats/group", {
    method: "POST",
    token: s.maya.token,
    body: JSON.stringify({ name: "Saturday hike", members: [s.arjun.id, s.lena.id, s.sam.id] }),
  });
  const g1 = await send(group._id, "maya", "Still on for Saturday? Forecast says clear until 3");
  // Strangers get an invite rather than being added
  for (const key of ["arjun", "lena", "sam"] as const) {
    await call(`/chats/${group._id}/invite/accept`, { method: "POST", token: s[key].token }).catch(
      () => {}, // already in: they share a chat from an earlier run
    );
  }
  await send(group._id, "lena", "Yes. I can drive, the car fits four");
  const g3 = await send(group._id, "sam", "I'm in. Bringing the good thermos");
  await react(g3._id, "maya", "❤️");
  await react(g3._id, "arjun", "❤️");
  await send(group._id, "arjun", "Trailhead at 7:30 then?", g1._id);
  await send(group._id, "maya", "7:30 works. I'll pack sandwiches for everyone");

  const lenaDm = await call<{ _id: string }>("/chats/direct", {
    method: "POST",
    token: s.maya.token,
    body: JSON.stringify({ targetUserId: s.lena.id }),
  });
  await send(lenaDm._id, "lena", "Did you see the photos from the market?");
  await send(lenaDm._id, "maya", "Not yet, send them over");

  const dm = await call<{ _id: string }>("/chats/direct", {
    method: "POST",
    token: s.maya.token,
    body: JSON.stringify({ targetUserId: s.arjun.id }),
  });
  const d1 = await send(dm._id, "arjun", "Are you around this evening?");
  await send(dm._id, "maya", "After 6, yes. What's up?");
  await send(dm._id, "arjun", "The landlord finally replied about the leak");
  const d4 = await send(
    dm._id,
    "arjun",
    "He says a plumber can come Thursday morning, but someone needs to be home to let them in",
  );
  await send(dm._id, "maya", "I work from home Thursday, I can do it", d4._id);
  const d6 = await send(dm._id, "arjun", "You're a lifesaver. Dinner's on me this week");
  await react(d6._id, "maya", "👍");
  await react(d1._id, "maya", "😂");
  await send(dm._id, "maya", "Deal. The new ramen place on 5th?");

  console.log("Seeded. Sign in as any of:");
  for (const p of PEOPLE) console.log(`  ${p.email}`);
  console.log(
    process.env.SEED_DEMO_PASSWORD
      ? "Password: the value of SEED_DEMO_PASSWORD"
      : `Password: ${DEMO_PASSWORD}`,
  );
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
