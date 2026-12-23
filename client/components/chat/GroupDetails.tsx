"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import {
  Check,
  LogOut,
  MoreHorizontal,
  Pencil,
  Shield,
  ShieldOff,
  UserMinus,
  UserPlus,
  X,
} from "lucide-react";

import api from "@/lib/axios";
import { UPLOAD_TIMEOUT_MS } from "@/lib/config";
import { chatCache } from "@/lib/chatCache";
import { isEncryptedGroup } from "@/lib/encryption";
import { failureMessage } from "@/lib/errors";
import {
  leaveGroup,
  removeFromGroup,
  renameEncryptedGroup,
  setEncryptedGroupPhoto,
  setGroupAdmin,
  useGroupFace,
} from "@/lib/groups";
import { useGroupStore } from "@/stores/groupStore";
import { imageFileError } from "@/lib/messaging";
import { useAuthStore } from "@/stores/authStore";
import type { ApiResponse, IChat, IPublicUser, IUserSummary } from "@/types";
import { UserAvatar } from "@/components/user/UserAvatar";
import { SwitchRow } from "@/components/settings/controls";
import { ImageUploadButton } from "@/components/shared/ImageUploadButton";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";

import { GroupEncryption } from "./GroupEncryption";

interface GroupDetailsProps {
  chat: IChat;
  onOpenProfile: (userId: string) => void;
  onAddMembers: () => void;
}

/**
 * Everything about a group: name and photo (editable by admins), members
 * with admin actions, add members, and leave. Changes arrive back through
 * chat:updated, so this only stores what the server returns.
 */
export function GroupDetails({
  chat,
  onOpenProfile,
  onAddMembers,
}: GroupDetailsProps) {
  const router = useRouter();
  const queryClient = useQueryClient();
  const me = useAuthStore((s) => s.user);
  const isAdmin = !!me && chat.admins.includes(me._id);

  const [renaming, setRenaming] = useState(false);
  const encrypted = isEncryptedGroup(chat);
  const face = useGroupFace(chat._id, chat);
  const view = useGroupStore((s) => s.views[chat._id]);
  const waiting = new Set(view?.unconfirmed.map((u) => u.id));
  const [name, setName] = useState(face.name);
  const [busy, setBusy] = useState<string | null>(null);

  const store = (updated: IChat | null | undefined) => {
    if (updated) chatCache(queryClient).upsertChat(updated);
  };

  async function run<T>(
    key: string,
    action: () => Promise<T>,
    failure: string,
  ): Promise<T | null> {
    setBusy(key);
    try {
      return await action();
    } catch (error) {
      toast.error(failureMessage(error, failure));
      return null;
    } finally {
      setBusy(null);
    }
  }

  /**
   * The same for encrypted groups, where lib/groups.ts signs the change and stores the
   * answer. Resolves to whether it worked.
   */
  const runSigned = async (key: string, action: () => Promise<unknown>, failure: string) =>
    (await run(key, async () => (await action(), true), failure)) ?? false;

  async function saveName() {
    const trimmed = name.trim();
    if (trimmed === face.name) return setRenaming(false);
    if (trimmed.length < 2)
      return toast.error("Use at least 2 characters for the group name");
    if (encrypted) {
      const ok = await runSigned(
        "rename",
        () => renameEncryptedGroup(chat._id, trimmed),
        "Couldn't rename the group. Try again",
      );
      return void (ok && setRenaming(false));
    }
    const res = await run(
      "rename",
      () =>
        api.patch<ApiResponse<IChat>>(`/chats/${chat._id}`, { name: trimmed }),
      "Couldn't rename the group. Try again",
    );
    if (res) {
      store(res.data.data);
      setRenaming(false);
    }
  }

  async function changePhoto(file: File) {
    const error = imageFileError(file);
    if (error) return void toast.error(error);
    if (encrypted) {
      return void runSigned(
        "photo",
        () => setEncryptedGroupPhoto(chat._id, file),
        "Couldn't change the group photo. Try again",
      );
    }
    const form = new FormData();
    form.append("image", file);
    const res = await run(
      "photo",
      () =>
        api.patch<ApiResponse<{ chat: IChat }>>(
          `/chats/${chat._id}/avatar`,
          form,
          {
            headers: { "Content-Type": "multipart/form-data" },
        timeout: UPLOAD_TIMEOUT_MS,
          },
        ),
      "Couldn't change the group photo. Try again",
    );
    if (res) store(res.data.data?.chat);
  }

  async function setAdmin(member: IPublicUser, makeAdmin: boolean) {
    const url = `/chats/${chat._id}/admins/${member._id}`;
    const failure = makeAdmin
      ? "Couldn't make them an admin. Try again"
      : "Couldn't remove them as admin. Try again";
    if (encrypted) {
      return void runSigned(
        `admin:${member._id}`,
        () => setGroupAdmin(chat._id, member._id, makeAdmin),
        failure,
      );
    }
    const res = await run(
      `admin:${member._id}`,
      () =>
        makeAdmin
          ? api.put<ApiResponse<IChat>>(url)
          : api.delete<ApiResponse<IChat>>(url),
      failure,
    );
    if (res) store(res.data.data);
  }

  async function removeMember(member: IPublicUser) {
    if (
      !window.confirm(`Remove ${member.name} from ${face.name}?`)
    )
      return;
    if (encrypted) {
      return void runSigned(
        `remove:${member._id}`,
        () => removeFromGroup(chat._id, member._id),
        "Couldn't remove them. Try again",
      );
    }
    const res = await run(
      `remove:${member._id}`,
      () =>
        api.delete<ApiResponse<IChat | null>>(
          `/chats/${chat._id}/members/${member._id}`,
        ),
      "Couldn't remove them. Try again",
    );
    if (res) store(res.data.data);
  }

  async function cancelInvite(person: IUserSummary) {
    if (encrypted) {
      return void runSigned(
        `invite:${person._id}`,
        () => removeFromGroup(chat._id, person._id),
        "Couldn't cancel the invite. Try again",
      );
    }
    const res = await run(
      `invite:${person._id}`,
      () =>
        api.delete<ApiResponse<IChat | null>>(`/chats/${chat._id}/members/${person._id}`),
      "Couldn't cancel the invite. Try again",
    );
    if (res) store(res.data.data);
  }

  async function setHideHistory(hideHistory: boolean) {
    const res = await run(
      "history",
      () => api.patch<ApiResponse<IChat>>(`/chats/${chat._id}`, { hideHistory }),
      "Couldn't change that setting. Try again",
    );
    if (res) store(res.data.data);
  }

  async function leave() {
    if (!me) return;
    const lastAdmin =
      isAdmin && chat.admins.length === 1 && chat.members.length > 1;
    const warning = lastAdmin
      ? `Leave ${face.name}? You're the only admin, so the longest-standing member will become admin.`
      : `Leave ${face.name}?`;
    if (!window.confirm(warning)) return;
    const res = await run(
      "leave",
      async () => {
        if (encrypted) await leaveGroup(chat._id);
        else await api.delete(`/chats/${chat._id}/members/${me._id}`);
        return true;
      },
      "Couldn't leave the group. Try again",
    );
    if (res) {
      chatCache(queryClient).removeChat(chat._id);
      router.push("/chats");
    }
  }

  // Admins first, then everyone else by name; you at the top of your section
  const members = [...chat.members].sort((a, b) => {
    const rank = (m: IPublicUser) =>
      (chat.admins.includes(m._id) ? 0 : 2) + (m._id === me?._id ? 0 : 1);
    return rank(a) - rank(b) || a.name.localeCompare(b.name);
  });

  return (
    <div className="flex flex-col">
      {/* Photo and name */}
      <div className="flex flex-col items-center gap-3 px-4 pt-6 pb-4">
        {isAdmin ? (
          <ImageUploadButton
            onFileSelect={changePhoto}
            isUploading={busy === "photo"}
            previewUrl={face.avatar || undefined}
            name={face.name}
            size="md"
          />
        ) : (
          <UserAvatar name={face.name} avatar={face.avatar} size="xl" />
        )}

        {renaming ? (
          <form
            method="post"
            className="flex w-full items-center gap-1"
            onSubmit={(e) => {
              e.preventDefault();
              void saveName();
            }}
          >
            <Input
              autoFocus
              value={name}
              maxLength={100}
              onChange={(e) => setName(e.target.value)}
              onKeyDown={(e) => e.key === "Escape" && setRenaming(false)}
              aria-label="Group name"
              className="h-9"
            />
            <Button
              type="submit"
              size="icon"
              variant="ghost"
              disabled={busy === "rename"}
              aria-label="Save name"
            >
              <Check />
            </Button>
            <Button
              type="button"
              size="icon"
              variant="ghost"
              onClick={() => setRenaming(false)}
              aria-label="Cancel renaming"
            >
              <X />
            </Button>
          </form>
        ) : (
          <div className="flex max-w-full items-center gap-1">
            <h3 className="truncate font-heading text-lg font-semibold text-foreground">
              {face.name}
            </h3>
            {isAdmin && (
              <Button
                variant="ghost"
                size="icon-sm"
                onClick={() => {
                  setName(face.name);
                  setRenaming(true);
                }}
                aria-label="Rename group"
              >
                <Pencil />
              </Button>
            )}
          </div>
        )}
      </div>

      {/* Members */}
      <div className="px-2">
        <p className="px-2 pb-2 text-xs text-muted-foreground">
          {chat.members.length} {chat.members.length === 1 ? "member" : "members"}
        </p>

        {isAdmin && (
          <button
            type="button"
            onClick={onAddMembers}
            className="flex h-12 w-full items-center gap-3 rounded-lg px-2 text-sm text-foreground transition-colors outline-none hover:bg-raised focus-visible:ring-2 focus-visible:ring-ring"
          >
            <span className="flex size-8 items-center justify-center rounded-full border border-dashed border-input">
              <UserPlus className="size-4 stroke-[1.5] text-muted-foreground" />
            </span>
            Add members
          </button>
        )}

        <ul aria-label="Members">
          {members.map((member) => {
            const memberIsAdmin = chat.admins.includes(member._id);
            const isSelf = member._id === me?._id;
            const showMenu = isAdmin && !isSelf;
            return (
              <li key={member._id} className="flex items-center gap-1">
                <button
                  type="button"
                  onClick={() => onOpenProfile(member._id)}
                  className="flex h-12 min-w-0 flex-1 items-center gap-3 rounded-lg px-2 text-left transition-colors outline-none hover:bg-raised focus-visible:ring-2 focus-visible:ring-ring"
                >
                  <UserAvatar name={member.name} avatar={member.avatar} size="sm" />
                  <span className="min-w-0 flex-1 truncate text-sm text-foreground">
                    {member.name}
                    {isSelf && <span className="text-muted-foreground"> (you)</span>}
                  </span>
                  {waiting.has(member._id) && (
                    <span className="shrink-0 text-xs text-destructive">Not confirmed</span>
                  )}
                  {memberIsAdmin && (
                    <span className="shrink-0 text-xs text-muted-foreground">Admin</span>
                  )}
                </button>
                {showMenu && (
                  <DropdownMenu>
                    <DropdownMenuTrigger asChild>
                      <Button
                        variant="ghost"
                        size="icon-sm"
                        disabled={busy?.endsWith(member._id)}
                        aria-label={`Options for ${member.name}`}
                      >
                        <MoreHorizontal />
                      </Button>
                    </DropdownMenuTrigger>
                    <DropdownMenuContent align="end" className="w-52">
                      {memberIsAdmin ? (
                        <DropdownMenuItem onClick={() => void setAdmin(member, false)}>
                          <ShieldOff />
                          Remove as admin
                        </DropdownMenuItem>
                      ) : (
                        <DropdownMenuItem onClick={() => void setAdmin(member, true)}>
                          <Shield />
                          Make admin
                        </DropdownMenuItem>
                      )}
                      <DropdownMenuItem
                        variant="destructive"
                        onClick={() => void removeMember(member)}
                      >
                        <UserMinus />
                        Remove from group
                      </DropdownMenuItem>
                    </DropdownMenuContent>
                  </DropdownMenu>
                )}
              </li>
            );
          })}
        </ul>
      </div>

      {isAdmin && !!chat.invited?.length && (
        <div className="mt-4 px-2">
          <p className="px-2 pb-2 text-xs text-muted-foreground">Invited</p>
          <ul aria-label="Invited">
            {chat.invited.map((person) => (
              <li key={person._id} className="flex h-12 items-center gap-3 px-2">
                <UserAvatar name={person.name} avatar={person.avatar} size="sm" />
                <span className="min-w-0 flex-1 truncate text-sm text-foreground">
                  {person.name}
                </span>
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() => void cancelInvite(person)}
                  disabled={busy === `invite:${person._id}`}
                  aria-label={`Cancel ${person.name}'s invite`}
                >
                  Cancel
                </Button>
              </li>
            ))}
          </ul>
        </div>
      )}

      <GroupEncryption chat={chat} />

      {isAdmin && !encrypted && (
        <div className="border-t border-border px-4 py-4">
          <SwitchRow
            title="Hide earlier messages"
            description="New members see only what's sent after they join"
            checked={chat.hideHistory ?? true}
            onChange={(on) => void setHideHistory(on)}
            disabled={busy === "history"}
          />
        </div>
      )}

      {/* Leave */}
      <div className="flex flex-col gap-1 border-t border-border px-2 pt-2 pb-4">
        {isAdmin && chat.admins.length > 1 && (
          <Button
            variant="ghost"
            onClick={() => me && void setAdmin({ ...me }, false)}
            disabled={busy !== null}
            className="justify-start px-2"
          >
            <ShieldOff />
            Step down as admin
          </Button>
        )}
        <Button
          variant="destructive-ghost"
          onClick={() => void leave()}
          disabled={busy === "leave"}
          className="justify-start px-2"
        >
          <LogOut />
          {busy === "leave" ? "Leaving…" : "Leave group"}
        </Button>
      </div>
    </div>
  );
}
