import { cn } from "@/lib/utils";
import { UserAvatar } from "@/components/user/UserAvatar";
import { bubble } from "@/components/chat/bubble";
import { ReadMark } from "@/components/chat/ReadMark";

/*
 * The auth page's one rich moment: a short conversation drawn with the app's
 * own bubbles, typing dots and read mark. Decorative (the headline beside it
 * says the same thing in words), so it's hidden from screen readers.
 */

type Line = { from: "lena" | "you"; text: string; time?: string; reaction?: string };

const LINES: Line[] = [
  { from: "lena", text: "Are you still going to the market tomorrow?" },
  { from: "lena", text: "Saturday crowds start around 11", time: "18:02" },
  { from: "you", text: "Yes, I'll be there by 10" },
  { from: "you", text: "Want me to pick anything up?", time: "18:04" },
  { from: "lena", text: "Those pears from last week, if they have them", time: "18:05", reaction: "🍐" },
  { from: "you", text: "Two bags of pears. Noted", time: "18:06" },
];

export function AuthPreview() {
  return (
    <div
      aria-hidden="true"
      className="w-full max-w-md overflow-hidden rounded-3xl border border-border bg-background shadow-float"
    >
      {/* Header, as in the app */}
      <div className="flex h-14 items-center gap-3 border-b border-border bg-sidebar px-4">
        <UserAvatar name="Lena Hoffmann" isOnline size="sm" />
        <div>
          <p className="text-sm font-medium text-foreground">Lena Hoffmann</p>
          <p className="text-xs text-muted-foreground">Online</p>
        </div>
      </div>

      <div className="bg-doodle px-4 pt-4 pb-3">
        <div className="mb-2 flex items-center gap-3 text-xs text-muted-foreground">
          <span className="h-px flex-1 bg-border" />
          Today
          <span className="h-px flex-1 bg-border" />
        </div>

        {LINES.map((line, i) => {
          const own = line.from === "you";
          const prev = LINES[i - 1];
          const next = LINES[i + 1];
          const joinTop = prev?.from === line.from;
          const joinBottom = next?.from === line.from;
          const last = i === LINES.length - 1;
          return (
            <div
              key={i}
              className={cn(
                "flex animate-rise flex-col",
                own ? "items-end" : "items-start",
                joinTop ? "mt-0.5" : "mt-3",
              )}
              style={{ animationDelay: `${Math.min(i, 5) * 60}ms` }}
            >
              <div
                className={bubble({
                  tone: own ? "own" : "other",
                  kind: "text",
                  own,
                  joinTop,
                  joinBottom,
                })}
              >
                {line.text}
              </div>
              {line.reaction && (
                <span className="relative z-10 -mt-1 ml-2 flex h-6 items-center gap-1 rounded-full border border-border bg-card px-2 text-xs text-subtle">
                  {line.reaction} 1
                </span>
              )}
              {line.time && (
                <span className="mt-1 flex items-center gap-1.5 px-1 text-xs text-muted-foreground tabular-nums">
                  {own && <ReadMark status={last ? "seen" : "delivered"} />}
                  {line.time}
                </span>
              )}
            </div>
          );
        })}

        <div className="mt-3 flex h-6 items-center gap-2 text-xs text-muted-foreground">
          <span className="flex items-center gap-1">
            {[0, 1, 2].map((i) => (
              <span
                key={i}
                className="block size-1.5 animate-typing rounded-full bg-muted-foreground"
                style={{ animationDelay: `${i * 160}ms` }}
              />
            ))}
          </span>
          Lena is typing
        </div>
      </div>

      {/* Composer, at rest */}
      <div className="bg-background px-4 pb-4">
        <div className="flex h-12 items-center rounded-2xl border border-input bg-card px-4 text-body text-muted-foreground">
          Message
        </div>
      </div>
    </div>
  );
}
