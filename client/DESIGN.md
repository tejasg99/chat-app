# Chat2vent design

The tokens live in `app/globals.css`. This file explains why they are what they are and how to use them. If the two disagree, the CSS is right and this file needs fixing.

## Direction

- **Product.** A real-time messenger for one-to-one chats and small groups (up to 50 people), with replies, reactions and photos.
- **Character.** Warm, quick, plain-spoken.
- **World.** Notes passed across a kitchen table: paper, pencil, ink and an orange lamp. The neutrals are graphite. Warmth comes from the orange accent and the pencil doodle, never from tinted surfaces.
- **Moments.** (1) The conversation itself: your own bubbles in the accent, photos shown large. (2) The auth page, where a conversation built in code (typing dots, seen mark) shows the product.
- **Signature.** The pencil read mark (`components/chat/ReadMark.tsx`): one muted tick when sent, two ticks when delivered, two orange ticks when seen. It is used for read receipts only.

## Color

One graphite ramp for each theme. The surfaces stay neutral because people look at them for hours.

| Token | Light | Dark | Use |
| --- | --- | --- | --- |
| `sidebar` | #ffffff | #0f0f10 | Chat list pane |
| `background` | #f7f7f8 | #141415 | Conversation pane, page |
| `card` / `popover` | #ffffff | #19191b / #1c1c1e | Cards, dialogs, menus |
| `raised` | #f1f1f2 | #232325 | Hover, selected row, chips |
| `raised-strong` | #e7e7e9 | #2c2c2f | Pressed, stronger fills |
| `bubble-in` | #ffffff | #232325 | Other people's bubbles |
| `border` | ink at 8% | paper at 8% | Hairlines |
| `input` | ink at 14% | paper at 12% | Field borders |

There are three text roles: `foreground` (primary), `subtle` (secondary) and `muted-foreground` (meta, placeholders).

**Accent.** Orange `primary` (#c2410c in both themes), always with white `primary-foreground` text: black text on light surfaces, white text on orange. The dark focus ring stays brighter (#f97316). It is used only on your own bubbles, the primary action in a view, unread counts, the selected-row rail and the focus ring. When the accent is used as text on a surface (the seen mark, links), use `accent-ink`, which is tuned for contrast.

**Semantic colors.** `destructive` for errors and destructive actions, and `positive` for the online dot. Nothing else gets a hue.

No gradients, glows, colored shadows or glass. Depth comes from surface steps and hairlines. The one exception is `.shadow-float`, a soft neutral shadow for things that float (dialogs, menus, the auth preview card).

`test/tokens.test.ts` checks every text/surface pair for 4.5:1 contrast and every UI pair for 3:1, in both themes. If you change a token, run the test.

## Type

- Inter (`font-sans`) for the interface. Manrope (`font-heading`, weights 500–600) for the wordmark, dialog titles and page headings.
- Body text is 15px on a 22px line height (`text-body`). Meta text is 12px, and nothing is smaller.
- Weights are 400, 500 and 600. Hierarchy comes from size and color, not heavier weights.
- Sentence case everywhere. No uppercase tracked labels and no italic.
- Times and counts use `tabular-nums`.

## Spacing and layout

- Everything sits on the 4px grid.
- The layout has three panes. The chat list is 280px wide (`w-70`). The conversation fills the rest, and its messages are capped at `max-w-3xl`. The details panel is 320px. On screens 1280px and wider (`WIDE_QUERY`) it sits inline and can be pinned. Below that it opens as a sheet (full width on phones).
- The details panel is the only place for profiles and group info.
- Chat rows are 64px tall. The header is 56px tall.
- Auth pages are split: the form sits on the left, and a product preview sits on a plain background on the right. Below `lg`, only the form shows.

## Radius

Radius grows with size: 6 for small chips, 8 for controls, 10–12 for inputs and menus, 16 for cards and dialogs, and 20–24 for large panels. Bubbles use 16, and the corner that faces the next or previous bubble from the same sender drops to 8 (`rounded-bubble-inner`). The `bubble` cva in `components/chat/bubble.ts` handles this.

## Components

- `components/ui/button.tsx` variants: `default` (accent, one per view), `secondary`, `outline`, `ghost`, `destructive`, `destructive-ghost` and `link`. On coarse pointers, sizes grow to 44px (`pointer-coarse:`).
- Menus share `components/ui/menu-styles.ts`.
- Message actions appear in three ways: as a hover/focus toolbar on fine pointers, in a context menu (right-click, Shift+F10, long-press on touch), and through keyboard focus on the bubble itself (`tabIndex=0`).
- Reaction chips are toggle buttons with `aria-pressed`.
- The message list is `role="log"`. The typing indicator is an always-mounted `role="status"`.
- Icons come from lucide at 16px with a 1.5 stroke, in the color of the surrounding text role. No emoji in the chrome (emoji are fine as message content and reactions).

## Motion

- One curve, `--ease-out` = `cubic-bezier(0.22, 1, 0.36, 1)`. Hover and press transitions are 150ms. Menus and entering content take 160–220ms (`animate-rise`).
- Transitions are named (`transition-colors`, `transition-[transform,opacity]`). There is no `transition-all`.
- Only live things loop: the typing dots, and the same dots (`components/shared/LiveDots.tsx`) while a random match is being looked for.
- `prefers-reduced-motion` turns off animations and transitions.
- Themes switch through `next-themes` with `disableTransitionOnChange`, so there's no flash and no fade.

## Visuals

The doodle (`public/doodle.svg`) is a dense, seamless tile of kitchen-table line drawings (cups, notes, envelopes, the read ticks, fruit, plants and small fillers), built by `scripts/generate-doodle.mjs` (`npm run doodle`, seeded so the output is stable). `.bg-doodle` uses it as a CSS mask over a four-corner warm gradient (`--doodle-a`…`--doodle-d`), so the strokes shift from orange to amber to rose across the pane. Dark puts it on a near-black backdrop (`--doodle-surface`), light on the page grey. Text that sits straight on it (the empty state, day labels) goes in a `.doodle-pill`. It appears in the conversation pane, the 404 page and the auth preview card. The app has no generated images.

## Copy

- Plain words, sentence case. Short labels and buttons have no trailing period, and nothing gets an exclamation mark.
- Toasts are only for failures the user can act on, or for results they can't see otherwise. A save that is already visible doesn't get a toast.
- Photos are called "Photo" everywhere: list previews, replies and notifications.
