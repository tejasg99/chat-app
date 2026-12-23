import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { http, HttpResponse } from "msw";
import type { GroupChange, GroupRef, GroupView } from "@/lib/e2ee/groups";
import { server } from "@/test/msw/server";
import { grace, makeChat, me } from "@/test/fixtures/messages";
import type { IChat } from "@/types";

// The engine has its own tests (lib/e2ee/groups.test.ts). Here a fake one signs, so these
// show what's sent with each change and what happens when someone else was faster
const signed: { ref: GroupRef; change: GroupChange }[] = [];
let view: Partial<GroupView> = {};
let failSigning: Error | null = null;
vi.mock("@/lib/e2ee/service", () => ({
  encryptionSupported: () => true,
  EncryptionService: class {
    call = async (method: string, ref: GroupRef, change: GroupChange) => {
      if (method === "group") {
        return {
          status: "ok",
          epoch: ref.epoch,
          signer: "u-me",
          profile: { name: "Hiking", photo: null },
          unconfirmed: [],
          blocked: [],
          gone: [],
          canSign: true,
          ...view,
        } satisfies GroupView;
      }
      if (method === "openGroupProfile") return { name: "Invited here", photo: null };
      if (method !== "signGroup") return undefined;
      if (failSigning) throw failSigning;
      signed.push({ ref, change });
      return { body: `list ${ref.epoch + 1}`, signature: "s", profile: "p" };
    };
    poke = () => {};
    stop = async () => {};
  },
}));

const { startEncryption, encryptFor, pinChats } = await import("./encryption");
const groups = await import("./groups");
const { queryClient } = await import("./queryClient");
const { chatKeys, inviteKeys } = await import("./chatCache");
const { useAuthStore } = await import("@/stores/authStore");
const { useEncryptionStore } = await import("@/stores/encryptionStore");
const { useGroupStore } = await import("@/stores/groupStore");

const linus = { _id: "u-linus", name: "Linus", avatar: "" };
const group = (extra: Partial<IChat> = {}): IChat =>
  makeChat({
    _id: "g-1",
    type: "group",
    members: [me, grace, linus],
    admins: [me._id],
    encryptedAt: "2026-12-20",
    epoch: 3,
    ...extra,
  });
const ok = (data: unknown) => HttpResponse.json({ data });
const refused = (code: string) =>
  HttpResponse.json({ message: code, data: { errors: [code] } }, { status: 409 });
const stored = () => queryClient.getQueryData<IChat[]>(chatKeys.list)!.find((c) => c._id === "g-1");
let stop = () => {};

beforeEach(() => {
  signed.length = 0;
  view = {};
  failSigning = null;
  queryClient.clear();
  localStorage.clear();
  useAuthStore.setState({ user: me, status: "authenticated" });
  useGroupStore.getState().reset();
  startEncryption(me._id);
  useEncryptionStore.getState().reset();
  useEncryptionStore.getState().setState({ status: "ready", needsPhrase: false });
  queryClient.setQueryData(chatKeys.list, [group()]);
});
afterEach(() => stop());

describe("an encrypted group", () => {
  it("is written to as a group, and never goes back to readable on the server's word", () => {
    expect(encryptFor("g-1", group(), me._id)).toMatchObject({ chatId: "g-1", epoch: 3 });
    pinChats([group()], me._id);
    expect(() => encryptFor("g-1", group({ encryptedAt: null }), me._id)).toThrow(/Nothing was/);
    expect(() => encryptFor("g-1", group({ type: "direct" }), me._id)).toThrow(/Nothing was sent/);
  });

  it("shows the name this device opened, not one from the server", async () => {
    const chat = group({ name: "From the server" });
    expect(groups.groupFace(chat).name).toBe("Encrypted group");
    queryClient.setQueryData(inviteKeys.list, [
      { chatId: "g-2", name: "", avatar: "", profile: { ciphertext: "x", by: grace._id } },
    ]);
    stop = groups.startGroups();
    await vi.waitFor(() => expect(groups.groupFace(chat).name).toBe("Hiking"));
    await vi.waitFor(() =>
      expect(useGroupStore.getState().faces["g-2"]?.name).toBe("Invited here"),
    );
    // It stays while a new one can't be read yet
    view = { profile: null };
    useEncryptionStore.getState().bump();
    await vi.waitFor(() => expect(useGroupStore.getState().views["g-1"].profile).toBeNull());
    expect(groups.groupFace(chat).name).toBe("Hiking");
    expect(groups.knownGroupNames()).toEqual({ "g-1": "Hiking", "g-2": "Invited here" });
  });

  it("is tidied up by an admin's app after someone left", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const sent = vi.fn();
    server.use(
      http.get("*/chats/g-1", () => ok(group())),
      http.post("*/chats/g-1/roster", async ({ request }) => {
        sent(await request.json());
        view = {};
        return ok(group({ epoch: 4 }));
      }),
    );
    view = { gone: ["u-left"] };
    stop = groups.startGroups();
    await vi.advanceTimersByTimeAsync(7000);
    await vi.waitFor(() => expect(sent).toHaveBeenCalledOnce());
    expect(signed.map((s) => s.change)).toEqual([{ remove: ["u-left"] }]);
    vi.useRealTimers();
  });
});

describe("changing one", () => {
  it("signs again on top when another admin was faster", async () => {
    let tries = 0;
    server.use(
      http.get("*/chats/g-1", () => ok(group({ epoch: 4 }))),
      http.delete("*/chats/g-1/members/u-linus", () =>
        ++tries === 1 ? refused("roster_changed") : ok(group({ epoch: 5, members: [me, grace] })),
      ),
    );
    await groups.removeFromGroup("g-1", linus._id);
    expect(signed.map((s) => s.ref.epoch)).toEqual([3, 4]);
    expect(stored()?.members).toHaveLength(2);
  });

  it("gives up after a few times, and at once when it's refused for another reason", async () => {
    server.use(
      http.get("*/chats/g-1", () => ok(group())),
      http.delete("*/chats/g-1/members/u-linus", () => refused("roster_changed")),
      http.put("*/chats/g-1/admins/u-linus", () => refused("other")),
    );
    await expect(groups.removeFromGroup("g-1", linus._id)).rejects.toBeTruthy();
    expect(signed).toHaveLength(4);
    signed.length = 0;
    await expect(groups.setGroupAdmin("g-1", linus._id, true)).rejects.toBeTruthy();
    expect(signed).toHaveLength(1);
  });

  it("asks for the new person's keys before signing them in", async () => {
    const order: string[] = [];
    server.use(
      http.post("*/chats/g-1/members/prepare", () => (order.push("prepare"), ok(null))),
      http.post("*/chats/g-1/members", async ({ request }) => {
        expect(await request.json()).toMatchObject({
          members: ["u-new"],
          roster: { body: "list 4" },
        });
        order.push("add");
        return ok(group({ epoch: 4 }));
      }),
    );
    await groups.addToGroup("g-1", ["u-new"]);
    expect(order).toEqual(["prepare", "add"]);
    expect(signed[0].change).toEqual({ add: ["u-new"] });
  });

  it("the last admin names who takes over, and can leave even if signing fails", async () => {
    const bodies: string[] = [];
    server.use(
      http.delete("*/chats/g-1/members/u-me", async ({ request }) => {
        bodies.push(await request.text());
        return ok(null);
      }),
    );
    useGroupStore.getState().setView("g-1", {
      unconfirmed: [{ id: grace._id, reason: "new" }],
    } as unknown as GroupView);
    await groups.leaveGroup("g-1");
    // Not Grace, whom nobody confirmed
    expect(signed[0].change).toEqual({ remove: [me._id], promote: linus._id });
    failSigning = new Error("locked");
    await groups.leaveGroup("g-1");
    expect(bodies[0]).toContain("list 4");
    expect(bodies.at(-1)).toBe("");
  });

  it("renames without telling the server the name", async () => {
    let body = "";
    server.use(
      http.put("*/chats/g-1/profile", async ({ request }) => {
        body = await request.text();
        return ok(group({ epoch: 4 }));
      }),
    );
    await groups.renameEncryptedGroup("g-1", "Book club");
    expect(signed[0].change).toEqual({ profile: { name: "Book club", photo: null } });
    expect(body).toContain("list 4");
    expect(body).not.toContain("Book club");
  });
});

describe("starting one", () => {
  it("signs in exactly the people who were picked, name included", async () => {
    let asked: unknown;
    const chat = group({ epoch: 0, members: [me, grace, linus, { _id: "u-extra", name: "Extra" }] });
    server.use(
      http.post("*/chats/group", async ({ request }) => {
        asked = await request.json();
        return ok(chat);
      }),
      http.post("*/chats/g-1/roster", () => ok({ ...chat, epoch: 1 })),
    );
    await groups.createEncryptedGroup("Hiking", [grace._id, linus._id]);
    expect(asked).toEqual({ members: [grace._id, linus._id], encrypted: true });
    expect(signed[0].change).toEqual({
      add: [grace._id, linus._id],
      profile: { name: "Hiking", photo: null },
    });
  });

  it("says so when not everyone is ready", async () => {
    server.use(http.post("*/chats/group", () => refused("not_ready")));
    expect(await groups.createEncryptedGroup("Hiking", [grace._id, linus._id])).toBeNull();
    expect(signed).toHaveLength(0);
  });

  it("turning it on vouches for everyone who was shown, and takes the name along", async () => {
    const plain = group({ encryptedAt: null, epoch: undefined, name: "Old name", avatar: "" });
    queryClient.setQueryData(chatKeys.list, [plain]);
    server.use(http.post("*/chats/g-1/encryption", () => ok(group({ epoch: 1 }))));
    expect(await groups.encryptGroup(plain)).toBe(true);
    expect(signed[0].change).toEqual({
      add: [me._id, grace._id, linus._id],
      profile: { name: "Old name", photo: null },
    });
  });
});
