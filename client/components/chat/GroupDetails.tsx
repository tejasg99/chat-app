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
import { chatCache } from "@/lib/chatCache";
import { apiErrorMessage } from "@/lib/errors";
import { imageFileError } from "@/lib/messaging";
import { useAuthStore } from "@/stores/authStore";
import type { ApiResponse, IChat, IPublicUser } from "@/types";
import { UserAvatar } from "@/components/user/UserAvatar";
import { ImageUploadButton } from "@/components/shared/ImageUploadButton";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";

interface GroupDetailsProps {
  chat: IChat;
  onOpenProfile: (userId: string) => void;
  onAddMembers: () => void;
}

const menuItem = "gap-2 px-3 py-2 rounded-lg text-sm cursor-pointer";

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
  const [name, setName] = useState(chat.name ?? "");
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
      toast.error(apiErrorMessage(error, failure));
      return null;
    } finally {
      setBusy(null);
    }
  }

  async function saveName() {
    const trimmed = name.trim();
    if (trimmed === chat.name) return setRenaming(false);
    if (trimmed.length < 2)
      return toast.error("Group name must be at least 2 characters.");
    const res = await run(
      "rename",
      () =>
        api.patch<ApiResponse<IChat>>(`/chats/${chat._id}`, { name: trimmed }),
      "Couldn't rename the group.",
    );
    if (res) {
      store(res.data.data);
      setRenaming(false);
    }
  }

  async function changePhoto(file: File) {
    const error = imageFileError(file);
    if (error) return void toast.error(error);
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
          },
        ),
      "Couldn't change the group photo.",
    );
    if (res) store(res.data.data?.chat);
  }

  async function setAdmin(member: IPublicUser, makeAdmin: boolean) {
    const url = `/chats/${chat._id}/admins/${member._id}`;
    const res = await run(
      `admin:${member._id}`,
      () =>
        makeAdmin
          ? api.put<ApiResponse<IChat>>(url)
          : api.delete<ApiResponse<IChat>>(url),
      makeAdmin
        ? "Couldn't make them an admin."
        : "Couldn't remove them as admin.",
    );
    if (res) store(res.data.data);
  }

  async function removeMember(member: IPublicUser) {
    if (
      !window.confirm(`Remove ${member.name} from ${chat.name ?? "the group"}?`)
    )
      return;
    const res = await run(
      `remove:${member._id}`,
      () =>
        api.delete<ApiResponse<IChat | null>>(
          `/chats/${chat._id}/members/${member._id}`,
        ),
      "Couldn't remove them.",
    );
    if (res) store(res.data.data);
  }

  async function leave() {
    if (!me) return;
    const lastAdmin =
      isAdmin && chat.admins.length === 1 && chat.members.length > 1;
    const warning = lastAdmin
      ? `Leave ${chat.name ?? "the group"}? You're the only admin, so the longest-standing member will become admin.`
      : `Leave ${chat.name ?? "the group"}?`;
    if (!window.confirm(warning)) return;
    const res = await run(
      "leave",
      () => api.delete(`/chats/${chat._id}/members/${me._id}`),
      "Couldn't leave the group.",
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
    <div className="flex flex-col h-full">
      {/* ── Photo and name ── */}
      <div className="flex flex-col items-center gap-3 px-6 pt-2 pb-5">
        {isAdmin ? (
          <ImageUploadButton
            onFileSelect={changePhoto}
            isUploading={busy === "photo"}
            previewUrl={chat.avatar || undefined}
            name={chat.name}
            size="md"
          />
        ) : (
          <UserAvatar
            name={chat.name ?? "Group"}
            avatar={chat.avatar}
            size="lg"
          />
        )}

        {renaming ? (
          <form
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
              className="h-9 bg-surface-container-highest border-0 rounded-lg"
            />
            <Button
              type="submit"
              size="icon"
              variant="ghost"
              disabled={busy === "rename"}
              aria-label="Save name"
              className="h-9 w-9 shrink-0"
            >
              <Check className="w-4 h-4" />
            </Button>
            <Button
              type="button"
              size="icon"
              variant="ghost"
              onClick={() => setRenaming(false)}
              aria-label="Cancel renaming"
              className="h-9 w-9 shrink-0"
            >
              <X className="w-4 h-4" />
            </Button>
          </form>
        ) : (
          <div className="flex items-center gap-1 max-w-full">
            <h3 className="font-heading text-lg font-semibold text-foreground truncate">
              {chat.name ?? "Group"}
            </h3>
            {isAdmin && (
              <button
                type="button"
                onClick={() => {
                  setName(chat.name ?? "");
                  setRenaming(true);
                }}
                className="w-7 h-7 rounded-full flex items-center justify-center text-muted-foreground hover:text-foreground hover:bg-surface-container-low"
                aria-label="Rename group"
              >
                <Pencil className="w-3.5 h-3.5" />
              </button>
            )}
          </div>
        )}
        <p className="text-xs text-muted-foreground">
          {chat.members.length}{" "}
          {chat.members.length === 1 ? "member" : "members"}
        </p>
      </div>

      {/* ── Members ── */}
      <div className="flex-1 overflow-y-auto px-3 pb-3">
        {isAdmin && (
          <button
            type="button"
            onClick={onAddMembers}
            className="w-full flex items-center gap-3 px-3 py-2.5 rounded-xl text-sm font-medium text-brand-primary hover:bg-surface-container-low transition-smooth"
          >
            <span className="w-8 h-8 rounded-full bg-surface-container flex items-center justify-center">
              <UserPlus className="w-4 h-4" />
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
                  className="flex-1 min-w-0 flex items-center gap-3 px-3 py-2.5 rounded-xl hover:bg-surface-container-low transition-smooth text-left"
                >
                  <UserAvatar
                    name={member.name}
                    avatar={member.avatar}
                    size="sm"
                  />
                  <span className="flex-1 min-w-0 text-sm font-medium text-foreground truncate">
                    {member.name}
                    {isSelf && (
                      <span className="text-muted-foreground font-normal">
                        {" "}
                        (you)
                      </span>
                    )}
                  </span>
                  {memberIsAdmin && (
                    <span className="text-xs font-medium px-2 py-0.5 rounded-full shrink-0 bg-surface-container text-foreground">
                      Admin
                    </span>
                  )}
                </button>
                {showMenu && (
                  <DropdownMenu>
                    <DropdownMenuTrigger asChild>
                      <button
                        type="button"
                        disabled={busy?.endsWith(member._id)}
                        className="w-8 h-8 shrink-0 rounded-full flex items-center justify-center text-muted-foreground hover:text-foreground hover:bg-surface-container-low disabled:opacity-50"
                        aria-label={`Options for ${member.name}`}
                      >
                        <MoreHorizontal className="w-4 h-4" />
                      </button>
                    </DropdownMenuTrigger>
                    <DropdownMenuContent
                      align="end"
                      className="w-52 bg-surface-container-lowest border-0 shadow-ambient rounded-xl"
                    >
                      {memberIsAdmin ? (
                        <DropdownMenuItem
                          className={menuItem}
                          onClick={() => void setAdmin(member, false)}
                        >
                          <ShieldOff className="w-4 h-4" />
                          Remove as admin
                        </DropdownMenuItem>
                      ) : (
                        <DropdownMenuItem
                          className={menuItem}
                          onClick={() => void setAdmin(member, true)}
                        >
                          <Shield className="w-4 h-4" />
                          Make admin
                        </DropdownMenuItem>
                      )}
                      <DropdownMenuItem
                        className={`${menuItem} text-destructive`}
                        onClick={() => void removeMember(member)}
                      >
                        <UserMinus className="w-4 h-4" />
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

      {/* ── Leave ── */}
      <div className="px-3 pb-5 pt-2">
        {isAdmin && chat.admins.length > 1 && (
          <button
            type="button"
            onClick={() => me && void setAdmin({ ...me }, false)}
            disabled={busy !== null}
            className="w-full flex items-center gap-3 px-3 py-2.5 rounded-xl text-sm text-foreground hover:bg-surface-container-low transition-smooth disabled:opacity-50"
          >
            <ShieldOff className="w-4 h-4" />
            Step down as admin
          </button>
        )}
        <button
          type="button"
          onClick={() => void leave()}
          disabled={busy === "leave"}
          className="w-full flex items-center gap-3 px-3 py-2.5 rounded-xl text-sm text-destructive hover:bg-destructive/5 transition-smooth disabled:opacity-50"
        >
          <LogOut className="w-4 h-4" />
          {busy === "leave" ? "Leaving…" : "Leave group"}
        </button>
      </div>
    </div>
  );
}
