"use client";

import { Loader2, Search, X } from "lucide-react";
import { cn } from "@/lib/utils";
import { Input } from "@/components/ui/input";
import { UserAvatar } from "@/components/user/UserAvatar";
import { useAuthStore } from "@/stores/authStore";
import type { ISearchUser } from "@/types";

/** Search box for finding people, with a spinner while results load. */
export function PeopleSearch({
  value,
  onChange,
  loading,
  placeholder = "Search by name or email",
  autoFocus,
}: {
  value: string;
  onChange: (value: string) => void;
  loading: boolean;
  placeholder?: string;
  autoFocus?: boolean;
}) {
  const unverified = useAuthStore((s) => s.user?.emailVerified === false);
  const Icon = loading ? Loader2 : Search;
  // The server refuses search until the email is verified: say so instead of "no matches"
  if (unverified) {
    return (
      <p role="status" className="rounded-lg border border-border px-3 py-2 text-sm text-subtle">
        Verify your email address first to find people. The link is in your inbox.
      </p>
    );
  }
  return (
    <div className="relative">
      <Icon
        aria-hidden="true"
        className={cn(
          "pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 stroke-[1.5] text-muted-foreground",
          loading && "animate-spin",
        )}
      />
      <Input
        type="search"
        autoFocus={autoFocus}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder={placeholder}
        aria-label={placeholder}
        className="pl-9"
      />
    </div>
  );
}

/** One person in a search result. `selected` makes it a toggle. */
export function PersonRow({
  user,
  online,
  selected,
  busy,
  onClick,
}: {
  user: ISearchUser;
  online?: boolean;
  selected?: boolean;
  busy?: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={busy}
      aria-pressed={selected}
      className="flex h-12 w-full items-center gap-3 rounded-lg px-2 text-left transition-colors outline-none hover:bg-raised focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-60 pointer-coarse:h-14"
    >
      <UserAvatar
        name={user.name}
        avatar={user.avatar}
        isOnline={online}
        size="sm"
        className="[--avatar-ring:var(--popover)]"
      />
      <span className="min-w-0 flex-1">
        <span className="block truncate text-sm text-foreground">{user.name}</span>
        {user.email && (
          <span className="block truncate text-xs text-muted-foreground">{user.email}</span>
        )}
      </span>
      {busy && <Loader2 aria-hidden="true" className="size-4 animate-spin text-muted-foreground" />}
    </button>
  );
}

/** The people picked so far, each removable. */
export function SelectedPeople({
  people,
  onRemove,
}: {
  people: ISearchUser[];
  onRemove: (user: ISearchUser) => void;
}) {
  if (people.length === 0) return null;
  return (
    <ul className="flex flex-wrap gap-1.5" aria-label="Selected">
      {people.map((u) => (
        <li
          key={u._id}
          className="flex h-8 items-center gap-1.5 rounded-lg border border-border bg-raised pr-1 pl-1"
        >
          <UserAvatar name={u.name} avatar={u.avatar} size="xs" />
          <span className="text-sm text-foreground">{u.name}</span>
          <button
            type="button"
            onClick={() => onRemove(u)}
            className="flex size-6 items-center justify-center rounded-md text-muted-foreground transition-colors outline-none hover:bg-raised-strong hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
            aria-label={`Remove ${u.name}`}
          >
            <X className="size-3.5 stroke-[1.5]" />
          </button>
        </li>
      ))}
    </ul>
  );
}

/** Quiet line in a results area: a hint or "no matches". */
export function ResultsNote({ children }: { children: React.ReactNode }) {
  return <p className="px-2 py-6 text-center text-sm text-muted-foreground">{children}</p>;
}
