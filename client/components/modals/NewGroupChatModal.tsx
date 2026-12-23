"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { useDebounce } from "use-debounce";
import { toast } from "sonner";
import { Loader2 } from "lucide-react";
import { useQuery, useQueryClient } from "@tanstack/react-query";

import api from "@/lib/axios";
import { ApiResponse, IChat, ISearchUser } from "@/types";
import { chatCache } from "@/lib/chatCache";
import { failureMessage } from "@/lib/errors";
import { createEncryptedGroup } from "@/lib/groups";
import { useAuthStore } from "@/stores/authStore";
import { useEncryptionStore } from "@/stores/encryptionStore";

import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { PeopleSearch, PersonRow, ResultsNote, SelectedPeople } from "./parts";

// The server wants at least two people besides you
const MIN_OTHERS = 2;

interface NewGroupChatModalProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

export function NewGroupChatModal({
  open,
  onOpenChange,
}: NewGroupChatModalProps) {
  const router = useRouter();
  const currentUser = useAuthStore((s) => s.user);
  const queryClient = useQueryClient();

  const [groupName, setGroupName] = useState("");
  const [search, setSearch] = useState("");
  const [selectedUsers, setSelectedUsers] = useState<ISearchUser[]>([]);
  const [creating, setCreating] = useState(false);
  const [debouncedSearch] = useDebounce(search, 350);

  // ── Search users ──────────────────────────────────────────────────────────
  const { data: users = [], isFetching } = useQuery({
    queryKey: ["user-search-group", debouncedSearch],
    queryFn: async () => {
      if (!debouncedSearch.trim()) return [];
      const { data } = await api.get<ApiResponse<ISearchUser[]>>(
        `/users/search?q=${encodeURIComponent(debouncedSearch)}`,
      );
      return data.data ?? [];
    },
    enabled: debouncedSearch.trim().length > 0,
  });

  const filteredUsers = users.filter(
    (u) =>
      u._id !== currentUser?._id &&
      !selectedUsers.some((s) => s._id === u._id) &&
      !currentUser?.blockedUsers?.includes(u._id),
  );

  function toggleUser(user: ISearchUser) {
    setSelectedUsers((prev) =>
      prev.some((u) => u._id === user._id)
        ? prev.filter((u) => u._id !== user._id)
        : [...prev, user],
    );
  }

  // ── Create group ──────────────────────────────────────────────────────────
  async function handleCreate() {
    if (groupName.trim().length < 2 || selectedUsers.length < MIN_OTHERS) return;

    setCreating(true);
    try {
      const name = groupName.trim();
      const members = selectedUsers.map((u) => u._id);
      // Encrypted when everyone in it can be, so the name isn't sent until that's known
      const canEncrypt = useEncryptionStore.getState().status === "ready";
      let chat = canEncrypt ? await createEncryptedGroup(name, members) : null;
      if (!chat) {
        const { data } = await api.post<ApiResponse<IChat>>("/chats/group", { name, members });
        if (!data.data) throw new Error(data.message);
        chat = data.data;
        // The server already subscribed our sockets to the new chat's room
        chatCache(queryClient).upsertChat(chat);
        if (canEncrypt) {
          toast.message("This group isn't encrypted: not everyone has encrypted chats set up");
        }
      }

      onOpenChange(false);
      resetForm();
      router.push(`/chats/${chat._id}`);
    } catch (err: unknown) {
      toast.error(failureMessage(err, "Couldn't create the group. Try again"));
    } finally {
      setCreating(false);
    }
  }

  function resetForm() {
    setGroupName("");
    setSearch("");
    setSelectedUsers([]);
  }

  function handleOpenChange(val: boolean) {
    if (!val) resetForm();
    onOpenChange(val);
  }

  const ready = groupName.trim().length >= 2 && selectedUsers.length >= MIN_OTHERS;
  const needed = MIN_OTHERS - selectedUsers.length;

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>New group</DialogTitle>
          <DialogDescription>
            Up to 50 people, including you. Some people choose to get an invite first
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-1.5">
          <Label htmlFor="group-name">Name</Label>
          <Input
            id="group-name"
            value={groupName}
            maxLength={100}
            onChange={(e) => setGroupName(e.target.value)}
            placeholder="Saturday hike"
          />
        </div>

        <div className="space-y-2">
          <Label>People</Label>
          <SelectedPeople people={selectedUsers} onRemove={toggleUser} />
          <PeopleSearch value={search} onChange={setSearch} loading={isFetching} />
        </div>

        <div className="-mx-2 max-h-52 overflow-y-auto">
          {debouncedSearch.trim() && filteredUsers.length === 0 && !isFetching ? (
            <ResultsNote>No one matches &ldquo;{debouncedSearch.trim()}&rdquo;</ResultsNote>
          ) : (
            filteredUsers.map((u) => (
              <PersonRow key={u._id} user={u} onClick={() => toggleUser(u)} />
            ))
          )}
        </div>

        <DialogFooter className="items-center sm:justify-between">
          <span className="text-xs text-muted-foreground" aria-live="polite">
            {needed > 0
              ? `Add ${needed} more ${needed === 1 ? "person" : "people"}`
              : `${selectedUsers.length} people`}
          </span>
          <div className="flex gap-2">
            <Button variant="ghost" onClick={() => handleOpenChange(false)}>
              Cancel
            </Button>
            <Button onClick={() => void handleCreate()} disabled={creating || !ready}>
              {creating && <Loader2 className="animate-spin" />}
              {creating ? "Creating…" : "Create group"}
            </Button>
          </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
