"use client";

import { SquarePen } from "lucide-react";
import { Button } from "@/components/ui/button";

interface EmptyChatsProps {
  onNewChat: () => void;
}

export function EmptyChats({ onNewChat }: EmptyChatsProps) {
  return (
    <div className="flex flex-col items-start gap-3 px-2 py-6">
      <p className="text-sm text-subtle">
        No chats yet. Find someone by name or email to start one.
      </p>
      <Button variant="secondary" size="sm" onClick={onNewChat}>
        <SquarePen />
        New message
      </Button>
    </div>
  );
}
