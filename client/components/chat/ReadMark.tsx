import { cn } from "@/lib/utils";
import type { ReceiptStatus } from "@/lib/receipts";

/*
 * The signature: a pencil-stroke tick. One muted tick when the server has the
 * message, two when it has reached the other person, two in the accent when
 * they've read it. Used for receipts and nowhere else.
 */

const LABEL: Record<ReceiptStatus, string> = {
  sent: "Sent",
  delivered: "Delivered",
  seen: "Seen",
};

// Slightly bowed strokes, so it reads as drawn rather than set
const TICK = "M1.6 6.8 Q3.1 8.1 4.6 9.7 Q7.3 5.7 10.4 2.3";

export function ReadMark({
  status,
  className,
}: {
  status: ReceiptStatus;
  className?: string;
}) {
  const double = status !== "sent";
  return (
    <svg
      role="img"
      aria-label={LABEL[status]}
      viewBox="0 0 16 12"
      width={16}
      height={12}
      fill="none"
      stroke="currentColor"
      strokeWidth={1.6}
      strokeLinecap="round"
      strokeLinejoin="round"
      className={cn(
        "shrink-0 transition-colors duration-200",
        status === "seen" ? "text-accent-ink" : "text-muted-foreground",
        className,
      )}
    >
      <title>{LABEL[status]}</title>
      <path d={TICK} />
      {double && <path d={TICK} transform="translate(4.6 0)" />}
    </svg>
  );
}
