import { clsx, type ClassValue } from "clsx"
import { extendTailwindMerge } from "tailwind-merge"

/*
 * tailwind-merge only knows Tailwind's default scales. A custom size from
 * app/globals.css (`--text-body`) would otherwise read as a text *colour*, and
 * `text-body` would silently drop `text-primary-foreground` from own bubbles.
 * Register every custom `--text-*` size here.
 */
const twMerge = extendTailwindMerge({
  extend: {
    theme: {
      text: ["body"],
    },
  },
})

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs))
}
