import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { cn } from "@/lib/utils";

interface UserAvatarProps {
  name: string;
  avatar?: string;
  isOnline?: boolean;
  size?: "xs" | "sm" | "md" | "lg" | "xl";
  className?: string;
}

const sizeMap = {
  xs: { avatar: "size-6", dot: "size-2", text: "text-xs" },
  sm: { avatar: "size-8", dot: "size-2.5", text: "text-xs" },
  md: { avatar: "size-10", dot: "size-3", text: "text-sm" },
  lg: { avatar: "size-16", dot: "size-3.5", text: "text-lg" },
  xl: { avatar: "size-20", dot: "size-4", text: "text-xl" },
};

function getInitials(name: string): string {
  return name
    .split(" ")
    .filter(Boolean)
    .slice(0, 2)
    .map((n) => n[0])
    .join("")
    .toUpperCase();
}

export function UserAvatar({
  name,
  avatar,
  isOnline = false,
  size = "md",
  className,
}: UserAvatarProps) {
  const { avatar: avatarSize, dot: dotSize, text: textSize } = sizeMap[size];

  return (
    <div className={cn("relative inline-flex shrink-0", className)}>
      <Avatar className={avatarSize}>
        <AvatarImage src={avatar} alt={name} />
        <AvatarFallback
          className={cn("bg-raised-strong font-medium text-subtle", textSize)}
        >
          {getInitials(name)}
        </AvatarFallback>
      </Avatar>

      {isOnline && (
        <span
          className={cn(
            "absolute right-0 bottom-0 block rounded-full bg-positive ring-2 ring-[var(--avatar-ring,var(--sidebar))]",
            dotSize,
          )}
          role="img"
          aria-label="Online"
        />
      )}
    </div>
  );
}
