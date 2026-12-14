"use client";

import { Shuffle, SquarePen } from "lucide-react";
import { Button } from "@/components/ui/button";

interface EmptyChatsProps {
  onNewChat: () => void;
  onRandomMatch: () => void;
}

export function EmptyChats({ onNewChat, onRandomMatch }: EmptyChatsProps) {
  return (
    <div className="flex flex-col items-start gap-3 px-2 py-6">
      <p className="text-sm text-subtle">
        No chats yet. Find someone by name or email, or get matched with someone who&apos;s
        online.
      </p>
      <div className="flex flex-wrap gap-2">
        <Button variant="secondary" size="sm" onClick={onNewChat}>
          <SquarePen />
          New message
        </Button>
        <Button variant="ghost" size="sm" onClick={onRandomMatch}>
          <Shuffle />
          Random match
        </Button>
      </div>
    </div>
  );
}
