import api from "@/lib/axios";
import { chatCache, chatKeys, inviteKeys } from "@/lib/chatCache";
import { UPLOAD_TIMEOUT_MS } from "@/lib/config";
import { encryption, groupRef, isEncryptedGroup } from "@/lib/encryption";
import { hasErrorCode } from "@/lib/errors";
import { queryClient } from "@/lib/queryClient";
import type { GroupChange, GroupProfile, GroupView, SignedRoster } from "@/lib/e2ee/groups";
import type { PhotoInfo } from "@/lib/e2ee/payload";
import { useAuthStore } from "@/stores/authStore";
import { useEncryptionStore } from "@/stores/encryptionStore";
import { useGroupStore, type GroupFace } from "@/stores/groupStore";
import type { ApiResponse, IChat, IGroupInvite, ISealedProfile } from "@/types";

/*
 * Encrypted groups (M16), as the rest of the app uses them. Every change of who's in one
 * goes to the server with a member list signed on this device (e2ee/groups.ts); names and
 * photos are opened here and shown from stores/groupStore.ts.
 */

// ─── Names and photos ─────────────────────────────────────────────────────────

const UNREAD_NAME = "Encrypted group";

type Named = Pick<IChat, "name" | "avatar" | "profile"> & { encryptedAt?: string | null };

/** What to call a group and its photo. `face` is what this device could open, if anything. */
export function faceOf(group: Named, face: GroupFace | undefined): { name: string; avatar?: string } {
  if (!group.encryptedAt && !group.profile) {
    return { name: group.name || "Group", avatar: group.avatar };
  }
  return { name: face?.name ?? UNREAD_NAME, avatar: face?.photo };
}

export const groupFace = (chat: IChat) =>
  faceOf(chat, useGroupStore.getState().faces[chat._id]);

export function useGroupFace(id: string, group: Named) {
  const face = useGroupStore((s) => s.faces[id]);
  return faceOf(group, face);
}

/** Opened photos by their key. A rename keeps the photo, so it isn't fetched again. */
const photos = new Map<string, Promise<string>>();

function photoUrlOf(chatId: string, { info, mime }: PhotoInfo): Promise<string> {
  const known = photos.get(info);
  if (known) return known;
  const opening = (async () => {
    const [{ data }, { decryptFile }] = await Promise.all([
      api.get<ArrayBuffer>(`/chats/${chatId}/photo`, { responseType: "arraybuffer" }),
      import("@/lib/e2ee/engine"),
    ]);
    const bytes = await decryptFile(new Uint8Array(data), info);
    return URL.createObjectURL(new Blob([bytes], { type: mime }));
  })();
  photos.set(info, opening);
  // Not there yet, or another one by now: tried again with the next change
  opening.catch(() => photos.delete(info));
  return opening;
}

async function showProfile(chatId: string, profile: GroupProfile | null): Promise<void> {
  // Its key hasn't arrived: the name from before stays
  if (!profile) return;
  const { faces, setFace } = useGroupStore.getState();
  const { name, photo } = profile;
  const before = faces[chatId];
  if (before?.name !== name || (!photo && before.photo)) {
    setFace(chatId, { name, ...(photo && { photo: before?.photo }) });
  }
  if (!photo) return;
  const url = await photoUrlOf(chatId, photo).catch(() => undefined);
  const now = useGroupStore.getState().faces[chatId];
  if (url && now?.name === name && now.photo !== url) setFace(chatId, { name, photo: url });
}

// ─── Keeping up ───────────────────────────────────────────────────────────────

const me = () => useAuthStore.getState().user?._id ?? "";
const chatOf = (chatId: string) => chatCache(queryClient).getChat(chatId);

/** Gets one chat anew and stores it. */
export async function refetchChat(chatId: string): Promise<IChat> {
  const { data } = await api.get<ApiResponse<IChat>>(`/chats/${chatId}`);
  if (!data.data) throw new Error(data.message);
  chatCache(queryClient).upsertChat(data.data);
  return data.data;
}

/** Your keys changed and no other admin is left to confirm you: signing again does it */
const isStaleSelf = (view: GroupView) => view.unconfirmed.some((u) => u.id === me());

const DEBOUNCE_MS = 50;
/** An admin's app takes people off the list who left. Several do: not all at once. */
const TIDY_MS = () => 2000 + Math.random() * 4000;

/**
 * Checks encrypted groups and opens their names whenever they or the keys change, for as
 * long as someone is signed in. Returns how to stop.
 */
export function startGroups(): () => void {
  const seen = new Map<string, string>();
  const tidying = new Map<string, ReturnType<typeof setTimeout>>();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let running = false;
  let again = false;
  let over = false;

  const tidy = (chatId: string) => {
    tidying.delete(chatId);
    void changeGroup(
      chatId,
      ({ gone, staleSelf }) => (gone.length > 0 || staleSelf ? { remove: gone } : null),
      (roster) => api.post<ApiResponse<IChat>>(`/chats/${chatId}/roster`, roster),
      { refetch: true },
    ).catch(() => {}); // Another admin's app was faster, or it's tried with the next change
  };

  const checkChat = async (chat: IChat) => {
    const view = await encryption("group", groupRef(chat));
    if (over) return;
    useGroupStore.getState().setView(chat._id, view);
    void showProfile(chat._id, view.profile);
    const untidy = view.gone.length > 0 || isStaleSelf(view);
    if (untidy && view.canSign && !tidying.has(chat._id)) {
      tidying.set(chat._id, setTimeout(tidy, TIDY_MS(), chat._id));
    }
  };

  const checkInvite = async (chatId: string, profile: ISealedProfile) => {
    const opened = await encryption("openGroupProfile", chatId, profile);
    if (!over) void showProfile(chatId, opened);
  };

  const run = async () => {
    if (running) {
      again = true;
      return;
    }
    running = true;
    do {
      again = false;
      const { status, version } = useEncryptionStore.getState();
      if (status !== "ready") break;
      const work: [string, string, () => Promise<void>][] = [];
      for (const chat of queryClient.getQueryData<IChat[]>(chatKeys.list) ?? []) {
        if (!isEncryptedGroup(chat)) continue;
        const key = JSON.stringify([version, groupRef(chat)]);
        work.push([chat._id, key, () => checkChat(chat)]);
      }
      for (const { chatId, profile } of queryClient.getQueryData<IGroupInvite[]>(inviteKeys.list) ??
        []) {
        if (!profile) continue;
        const key = JSON.stringify([version, profile]);
        work.push([chatId, key, () => checkInvite(chatId, profile)]);
      }
      for (const [chatId, key, check] of work) {
        if (over) return;
        if (seen.get(chatId) === key) continue;
        seen.set(chatId, key);
        await check().catch(() => {}); // Offline: tried again when anything changes
      }
    } while (again);
    running = false;
  };
  const soon = () => {
    clearTimeout(timer);
    timer = setTimeout(() => void run(), DEBOUNCE_MS);
  };

  const stopChats = queryClient.getQueryCache().subscribe(({ query }) => {
    if (query.queryKey[0] === chatKeys.list[0] || query.queryKey[0] === inviteKeys.list[0]) soon();
  });
  const stopKeys = useEncryptionStore.subscribe((now, before) => {
    if (now.version !== before.version || now.status !== before.status) soon();
  });
  soon();

  return () => {
    over = true;
    clearTimeout(timer);
    tidying.forEach(clearTimeout);
    stopChats();
    stopKeys();
    useGroupStore.getState().reset();
    for (const url of photos.values()) void url.then(URL.revokeObjectURL).catch(() => {});
    photos.clear();
  };
}

// ─── Changing a group ─────────────────────────────────────────────────────────

const MAX_TRIES = 4;

type Commit = (roster: SignedRoster) => Promise<{ data: ApiResponse<IChat | null> }>;

/**
 * Signs a member list and sends it with the change it's for. When another admin changed the
 * group at the same moment, looks again and signs on top of theirs. `change` is worked out
 * from the group as it is then; null means there's nothing left to do.
 */
export async function changeGroup(
  chatId: string,
  change: (view: {
    chat: IChat;
    profile: GroupProfile | null;
    gone: string[];
    staleSelf: boolean;
  }) => GroupChange | null,
  commit: Commit,
  { refetch = false } = {},
): Promise<IChat | null> {
  for (let attempt = 1; ; attempt++) {
    const known = refetch || attempt > 1 ? await refetchChat(chatId) : chatOf(chatId);
    const chat = known ?? (await refetchChat(chatId));
    const view = await encryption("group", groupRef(chat));
    const { profile, gone } = view;
    const wanted = change({ chat, profile, gone, staleSelf: isStaleSelf(view) });
    if (!wanted) return chat;
    const roster = await encryption("signGroup", groupRef(chat), wanted);
    try {
      const { data } = await commit(roster);
      if (data.data) chatCache(queryClient).upsertChat(data.data);
      return data.data ?? null;
    } catch (error) {
      if (!hasErrorCode(error, "roster_changed") || attempt >= MAX_TRIES) throw error;
    }
  }
}

const signOnly =
  (chatId: string): Commit =>
  (roster) =>
    api.post<ApiResponse<IChat>>(`/chats/${chatId}/roster`, roster);

/** Names typed for groups whose first list couldn't be sent yet */
const typedNames = new Map<string, string>();

/** The first member list of a new group: these people, and its name. */
export async function finishGroup(chatId: string, people: string[], name?: string): Promise<void> {
  if (name) typedNames.set(chatId, name);
  await changeGroup(
    chatId,
    ({ chat }) => {
      if (chat.epoch) return null; // Another admin did it
      const here = new Set(groupRef(chat).members.concat(groupRef(chat).invited));
      return {
        add: people.filter((id) => here.has(id)),
        profile: { name: typedNames.get(chatId) ?? "New group", photo: null },
      };
    },
    signOnly(chatId),
  );
  typedNames.delete(chatId);
}

/** Starts an encrypted group. Null when not everyone is ready for one. */
export async function createEncryptedGroup(name: string, people: string[]): Promise<IChat | null> {
  let chat: IChat | null;
  try {
    const { data } = await api.post<ApiResponse<IChat>>("/chats/group", {
      members: people,
      encrypted: true,
    });
    chat = data.data ?? null;
  } catch (error) {
    if (hasErrorCode(error, "not_ready")) return null;
    throw error;
  }
  if (!chat) throw new Error("Couldn't create the group. Try again");
  chatCache(queryClient).upsertChat(chat);
  // If this fails the group is there, and says what's left to do (GroupBar)
  await finishGroup(chat._id, people, name).catch(() => {});
  return chat;
}

export async function addToGroup(chatId: string, people: string[]): Promise<void> {
  // Their keys, for this device to sign
  await api.post(`/chats/${chatId}/members/prepare`, { members: people });
  await changeGroup(
    chatId,
    () => ({ add: people }),
    (roster) =>
      api.post<ApiResponse<IChat>>(`/chats/${chatId}/members`, { members: people, roster }),
  );
}

/** Removes someone or cancels their invite. */
export async function removeFromGroup(chatId: string, userId: string): Promise<void> {
  await changeGroup(
    chatId,
    () => ({ remove: [userId] }),
    (roster) =>
      api.delete<ApiResponse<IChat | null>>(`/chats/${chatId}/members/${userId}`, {
        data: { roster },
      }),
  );
}

export async function setGroupAdmin(
  chatId: string,
  userId: string,
  makeAdmin: boolean,
): Promise<void> {
  const url = `/chats/${chatId}/admins/${userId}`;
  await changeGroup(
    chatId,
    () => (makeAdmin ? { promote: userId } : { demote: userId }),
    (roster) =>
      makeAdmin
        ? api.put<ApiResponse<IChat>>(url, { roster })
        : api.delete<ApiResponse<IChat>>(url, { data: { roster } }),
  );
}

/** Leaves. An admin signs that they're gone; the last one also names who takes over. */
export async function leaveGroup(chatId: string): Promise<void> {
  const url = `/chats/${chatId}/members/${me()}`;
  const chat = chatOf(chatId);
  if (chat?.epoch && chat.admins.includes(me()) && chat.members.length > 1) {
    try {
      const signed = await changeGroup(
        chatId,
        ({ chat }) => {
          if (chat.admins.length > 1) return { remove: [me()] };
          const heir = chat.members.find((m) => m._id !== me() && isConfirmed(chatId, m._id));
          return heir ? { remove: [me()], promote: heir._id } : null;
        },
        (roster) => api.delete<ApiResponse<IChat | null>>(url, { data: { roster } }),
      );
      if (!signed) return;
    } catch {
      // Leaving always works, also when this device can't sign for it
    }
  }
  await api.delete(url);
}

const isConfirmed = (chatId: string, userId: string): boolean =>
  !useGroupStore.getState().views[chatId]?.unconfirmed.some((u) => u.id === userId);

/** Someone looked at these people and wants them in, with the keys they have now. */
export async function confirmMembers(chatId: string, people: string[]): Promise<void> {
  await changeGroup(chatId, () => ({ confirm: people }), signOnly(chatId));
}

/** Goes on with a member list this device couldn't check. */
export const acceptMemberList = (chat: IChat): Promise<void> =>
  encryption("acceptGroup", groupRef(chat));

// ─── Name and photo ───────────────────────────────────────────────────────────

const sendProfile =
  (chatId: string, change: "name" | "photo", photo: "keep" | "none" | "new", file?: Blob): Commit =>
  (roster) => {
    const form = new FormData();
    form.append("change", change);
    form.append("photo", photo);
    for (const [key, value] of Object.entries(roster)) form.append(key, value);
    if (file) form.append("file", file, "file");
    return api.put<ApiResponse<IChat>>(`/chats/${chatId}/profile`, form, {
      headers: { "Content-Type": "multipart/form-data" },
      timeout: UPLOAD_TIMEOUT_MS,
    });
  };

export async function renameEncryptedGroup(chatId: string, name: string): Promise<void> {
  let photo: "keep" | "none" = "keep";
  await changeGroup(
    chatId,
    ({ profile }) => {
      photo = profile?.photo ? "keep" : "none";
      return { profile: { name, photo: profile?.photo ?? null } };
    },
    (roster) => sendProfile(chatId, "name", photo)(roster),
  );
}

/** Group photos are shown small */
const PHOTO_SIZE = { w: 512, h: 512 };

export async function setEncryptedGroupPhoto(chatId: string, file: Blob): Promise<void> {
  const [{ preparePhoto }, { encryptFile }] = await Promise.all([
    import("@/lib/e2ee/photo"),
    import("@/lib/e2ee/engine"),
  ]);
  const { bytes, mime, w, h } = await preparePhoto(file, PHOTO_SIZE);
  const { data, info } = await encryptFile(bytes);
  const sealed = new Blob([data], { type: "application/octet-stream" });
  await changeGroup(
    chatId,
    ({ chat, profile }) => ({
      profile: { name: profile?.name ?? groupFace(chat).name, photo: { info, mime, w, h } },
    }),
    sendProfile(chatId, "photo", "new", sealed),
  );
}

// ─── Turning it on ────────────────────────────────────────────────────────────

/** A photo that's shown on the page already, as a file. Our photo host allows it (CORS). */
const loadPhoto = (url: string): Promise<Blob> =>
  new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = "anonymous";
    img.onload = () => {
      const canvas = document.createElement("canvas");
      canvas.width = img.naturalWidth;
      canvas.height = img.naturalHeight;
      canvas.getContext("2d")!.drawImage(img, 0, 0);
      canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error("No photo"))), "image/png");
    };
    img.onerror = () => reject(new Error("No photo"));
    img.src = url;
  });

/**
 * Encrypts a group that wasn't. The server forgets its name and photo, so both go back
 * encrypted. False when the photo couldn't be kept.
 */
export async function encryptGroup(chat: IChat): Promise<boolean> {
  const { members, invited } = groupRef(chat);
  const name = chat.name || "Group";
  const photo = chat.avatar ? await loadPhoto(chat.avatar).catch(() => null) : null;
  await changeGroup(
    chat._id,
    ({ chat: now }) => {
      if (now.encryptedAt) return null;
      return { add: [...members, ...invited], profile: { name, photo: null } };
    },
    (roster) => api.post<ApiResponse<IChat>>(`/chats/${chat._id}/encryption`, { roster }),
  );
  if (!chat.avatar) return true;
  if (!photo) return false;
  return setEncryptedGroupPhoto(chat._id, photo).then(
    () => true,
    () => false,
  );
}

/** Names of the encrypted groups this device can read, for "Export my data" */
export const knownGroupNames = (): Record<string, string> =>
  Object.fromEntries(
    Object.entries(useGroupStore.getState().faces).map(([id, face]) => [id, face.name]),
  );
