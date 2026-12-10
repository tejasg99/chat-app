"use client";

import { useState } from "react";
import { Hand, Heart, PartyPopper, Smile, Star, type LucideIcon } from "lucide-react";
import { cn } from "@/lib/utils";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";

// ─── Emoji dataset ────────────────────────────────────────────────────────────

const EMOJI_CATEGORIES = [
  {
    label: "Frequent",
    icon: Star,
    emojis: ["👍", "❤️", "😂", "😮", "😢", "🔥", "👏", "🎉", "🙏", "💯"],
  },
  {
    label: "Smileys",
    icon: Smile,
    emojis: [
      "😀", "😃", "😄", "😁", "😅", "😂", "🤣", "😊",
      "😇", "🥰", "😍", "🤩", "😘", "😋", "😛", "😜",
      "🤪", "🤑", "🤗", "🤭", "😐", "😑", "😶", "😏",
      "😒", "🙄", "😬", "😮", "😲", "😳", "🥺", "😦",
      "😧", "😨", "😰", "😢", "😭", "😱", "😖", "😣",
      "😞", "😓", "😩", "😫", "🥱", "😤", "😠", "😡",
    ],
  },
  {
    label: "Gestures",
    icon: Hand,
    emojis: [
      "👍", "👎", "👌", "✌️", "🤞", "🤟", "🤙", "👈",
      "👉", "👆", "👇", "☝️", "✋", "🤚", "🖐️", "🖖",
      "👋", "🤜", "🤛", "👊", "✊", "🤝", "🙌", "👐",
      "🙏", "✍️", "💪", "🦾", "💅", "🤳", "🫶", "🫱",
    ],
  },
  {
    label: "Hearts",
    icon: Heart,
    emojis: [
      "❤️", "🧡", "💛", "💚", "💙", "💜", "🖤", "🤍",
      "🤎", "💔", "❣️", "💕", "💞", "💓", "💗", "💖",
      "💘", "💝", "💟", "♥️", "❤️‍🔥", "❤️‍🩹",
    ],
  },
  {
    label: "Fun",
    icon: PartyPopper,
    emojis: [
      "🎉", "🎊", "🎈", "🎁", "🏆", "🥇", "🎯", "🎮",
      "🔥", "⚡", "💥", "✨", "🌟", "⭐", "💫", "🌈",
      "🎵", "🎶", "🚀", "🛸", "🌍", "🌙", "☀️", "🌊",
      "👑", "💎", "🍕", "🍔", "🎂", "🍺", "🍾", "☕",
    ],
  },
] as const satisfies readonly { label: string; icon: LucideIcon; emojis: readonly string[] }[];

export const QUICK_REACTIONS = EMOJI_CATEGORIES[0].emojis;

// ─── Component ────────────────────────────────────────────────────────────────

interface ReactionPickerProps {
  onReact: (emoji: string) => void;
  /** The button that opens the picker */
  trigger?: React.ReactNode;
  side?: "top" | "bottom" | "left" | "right";
  align?: "start" | "center" | "end";
}

export function ReactionPicker({
  onReact,
  trigger,
  side = "top",
  align = "start",
}: ReactionPickerProps) {
  const [open, setOpen] = useState(false);
  const [activeCategory, setActiveCategory] = useState(0);
  const category = EMOJI_CATEGORIES[activeCategory];

  function handleSelect(emoji: string) {
    onReact(emoji);
    setOpen(false);
    setActiveCategory(0);
  }

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        {trigger ?? (
          <button
            type="button"
            className="flex size-8 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-raised hover:text-foreground"
            aria-label="Add reaction"
          >
            <Smile className="size-4 stroke-[1.5]" />
          </button>
        )}
      </PopoverTrigger>

      <PopoverContent
        className="w-76 gap-0 p-0"
        side={side}
        align={align}
        sideOffset={8}
        onClick={(e) => e.stopPropagation()}
      >
        <div role="tablist" aria-label="Emoji categories" className="flex gap-1 border-b border-border p-1">
          {EMOJI_CATEGORIES.map((cat, idx) => {
            const Icon = cat.icon;
            const selected = activeCategory === idx;
            return (
              <button
                key={cat.label}
                type="button"
                role="tab"
                aria-selected={selected}
                aria-label={cat.label}
                title={cat.label}
                onClick={() => setActiveCategory(idx)}
                className={cn(
                  "flex h-8 flex-1 items-center justify-center rounded-md transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring",
                  selected
                    ? "bg-raised text-foreground"
                    : "text-muted-foreground hover:bg-raised hover:text-foreground",
                )}
              >
                <Icon className="size-4 stroke-[1.5]" />
              </button>
            );
          })}
        </div>

        <p className="px-3 pt-2 pb-1 text-xs text-muted-foreground">{category.label}</p>

        <div role="tabpanel" aria-label={category.label} className="h-44 overflow-y-auto px-2 pb-2">
          <div className="grid grid-cols-8">
            {category.emojis.map((emoji) => (
              <button
                key={emoji}
                type="button"
                onClick={() => handleSelect(emoji)}
                className="flex size-8 items-center justify-center rounded-md text-lg transition-colors outline-none hover:bg-raised focus-visible:ring-2 focus-visible:ring-ring"
                aria-label={emoji}
              >
                {emoji}
              </button>
            ))}
          </div>
        </div>
      </PopoverContent>
    </Popover>
  );
}
