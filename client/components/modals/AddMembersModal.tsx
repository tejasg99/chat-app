"use client";

import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useDebounce } from "use-debounce";
import { toast } from "sonner";
import { Loader2 } from "lucide-react";

import api from "@/lib/axios";
import { ApiResponse, IChat, ISearchUser } from "@/types";
import { chatCache } from "@/lib/chatCache";
import { isEncryptedGroup } from "@/lib/encryption";
import { failureMessage } from "@/lib/errors";
import { addToGroup, useGroupFace } from "@/lib/groups";
import { useAuthStore } from "@/stores/authStore";

import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { PeopleSearch, PersonRow, ResultsNote, SelectedPeople } from "./parts";
import { Button } from "@/components/ui/button";

interface AddMembersModalProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  chat: IChat;
}

export function AddMembersModal({
  open,
  onOpenChange,
  chat,
}: AddMembersModalProps) {
  const currentUser = useAuthStore((s) => s.user);
  const queryClient = useQueryClient();

  const { name } = useGroupFace(chat._id, chat);
  const [search, setSearch] = useState("");
  const [selectedUsers, setSelectedUsers] = useState<ISearchUser[]>([]);
  const [adding, setAdding] = useState(false);
  const [debouncedSearch] = useDebounce(search, 350);

  // Including people already invited
  const existingMemberIds = new Set(
    [...chat.members, ...(chat.invited ?? [])].map((m) => m._id),
  );

  // ── Search users ──────────────────────────────────────────────────────────
  const { data: searchResults = [], isFetching } = useQuery({
    queryKey: ["user-search-add-members", debouncedSearch],
    queryFn: async () => {
      if (!debouncedSearch.trim()) return [];
      const { data } = await api.get<ApiResponse<ISearchUser[]>>(
        `/users/search?q=${encodeURIComponent(debouncedSearch)}`,
      );
      return data.data ?? [];
    },
    enabled: debouncedSearch.trim().length > 0,
  });

  // Filter: no existing members, no self, no already-selected, no blocked
  const filteredResults = searchResults.filter(
    (u) =>
      !existingMemberIds.has(u._id) &&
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

  // ── Add members API call ──────────────────────────────────────────────────
  async function handleAdd() {
    if (selectedUsers.length === 0) return;
    setAdding(true);
    try {
      const members = selectedUsers.map((u) => u._id);
      if (isEncryptedGroup(chat)) {
        await addToGroup(chat._id, members);
      } else {
        const { data } = await api.post<ApiResponse<IChat>>(
          `/chats/${chat._id}/members`,
          { members },
        );
        if (!data.data) throw new Error(data.message);

        // Everyone else gets chat:updated; update our copy from the response
        chatCache(queryClient).upsertChat(data.data);
      }

      handleClose();
    } catch (err: unknown) {
      toast.error(failureMessage(err, "Couldn't add them. Try again"));
    } finally {
      setAdding(false);
    }
  }

  function handleClose() {
    setSearch("");
    setSelectedUsers([]);
    onOpenChange(false);
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(val) => {
        if (!val) handleClose();
        else onOpenChange(true);
      }}
    >
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Add members</DialogTitle>
          <DialogDescription>
            {name} has {chat.members.length} of 50 people. Some
            people choose to get an invite first
            {isEncryptedGroup(chat) && ". Everyone you add needs encrypted chats set up"}
          </DialogDescription>
        </DialogHeader>

        <SelectedPeople people={selectedUsers} onRemove={toggleUser} />
        <PeopleSearch value={search} onChange={setSearch} loading={isFetching} autoFocus />

        <div className="-mx-2 max-h-60 min-h-24 overflow-y-auto">
          {!debouncedSearch.trim() ? (
            <ResultsNote>Results show up as you type</ResultsNote>
          ) : filteredResults.length === 0 && !isFetching ? (
            <ResultsNote>
              {searchResults.length > 0 ? (
                "Everyone who matches is already here or invited"
              ) : (
                <>No one matches &ldquo;{debouncedSearch.trim()}&rdquo;</>
              )}
            </ResultsNote>
          ) : (
            filteredResults.map((u) => (
              <PersonRow key={u._id} user={u} onClick={() => toggleUser(u)} />
            ))
          )}
        </div>

        <DialogFooter>
          <Button variant="ghost" onClick={handleClose}>
            Cancel
          </Button>
          <Button onClick={() => void handleAdd()} disabled={adding || selectedUsers.length === 0}>
            {adding && <Loader2 className="animate-spin" />}
            {adding
              ? "Adding…"
              : selectedUsers.length > 1
                ? `Add ${selectedUsers.length} people`
                : "Add"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
