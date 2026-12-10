import { cva } from "class-variance-authority";

/**
 * Bubble shape. Own messages carry the accent; others sit on the card
 * surface. Inside a run from one sender, the corners facing the run shrink
 * to the inner radius so the bubbles read as one block.
 */
export const bubble = cva("relative wrap-break-word", {
  variants: {
    tone: {
      own: "bg-primary text-primary-foreground",
      other: "border border-border bg-bubble-in text-foreground",
      deleted: "border border-dashed border-input bg-transparent text-muted-foreground",
    },
    kind: {
      text: "px-3.5 py-2 text-body",
      image: "overflow-hidden p-1",
    },
    joinTop: { true: "", false: "" },
    joinBottom: { true: "", false: "" },
    own: { true: "", false: "" },
  },
  compoundVariants: [
    { own: true, className: "rounded-bubble" },
    { own: false, className: "rounded-bubble" },
    { own: true, joinTop: true, className: "rounded-tr-bubble-inner" },
    { own: true, joinBottom: true, className: "rounded-br-bubble-inner" },
    { own: false, joinTop: true, className: "rounded-tl-bubble-inner" },
    { own: false, joinBottom: true, className: "rounded-bl-bubble-inner" },
  ],
});
