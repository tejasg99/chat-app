/*
 * One look for every menu (dropdown and context): 36px rows (44 on touch),
 * muted 16px icons at 1.5 stroke, a raised surface on focus.
 */
export const menuContentClass =
  "z-50 max-h-(--radix-dropdown-menu-content-available-height) min-w-48 overflow-x-hidden overflow-y-auto rounded-xl border border-border bg-popover p-1 text-popover-foreground shadow-float duration-200 data-open:animate-in data-open:fade-in-0 data-open:zoom-in-[0.98] data-closed:animate-out data-closed:fade-out-0 data-closed:zoom-out-[0.98] data-[side=bottom]:slide-in-from-top-1 data-[side=top]:slide-in-from-bottom-1 data-[side=left]:slide-in-from-right-1 data-[side=right]:slide-in-from-left-1"

export const menuItemClass =
  "relative flex h-9 cursor-default items-center gap-2.5 rounded-md px-2 text-sm text-foreground outline-hidden select-none pointer-coarse:h-11 focus:bg-raised data-disabled:pointer-events-none data-disabled:opacity-50 data-[variant=destructive]:text-destructive data-[variant=destructive]:focus:bg-destructive/10 [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4 [&_svg]:stroke-[1.5] [&_svg]:text-muted-foreground data-[variant=destructive]:[&_svg]:text-destructive"
