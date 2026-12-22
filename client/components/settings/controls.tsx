"use client";

import { useId, useRef } from "react";
import type { LucideIcon } from "lucide-react";
import { Switch } from "@/components/ui/switch";
import { cn } from "@/lib/utils";

interface Choice<T extends string> {
  value: T;
  label: string;
  Icon?: LucideIcon;
}

/** A setting with a few answers side by side. Arrow keys move between them. */
export function ChoiceRow<T extends string>({
  title,
  description,
  choices,
  value,
  onChange,
}: {
  title: string;
  description: string;
  choices: readonly Choice<T>[];
  /** Undefined until it's known */
  value: T | undefined;
  onChange: (value: T) => void;
}) {
  const id = useId();
  const group = useRef<HTMLDivElement>(null);
  const current = choices.findIndex((c) => c.value === value);

  function onKeyDown(e: React.KeyboardEvent) {
    const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[e.key];
    if (!step) return;
    e.preventDefault();
    const next = (Math.max(current, 0) + step + choices.length) % choices.length;
    onChange(choices[next].value);
    group.current?.querySelectorAll("button")[next]?.focus();
  }

  return (
    <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
      <div className="min-w-0 flex-1 basis-56">
        <p id={`${id}-title`} className="text-sm font-medium text-foreground">
          {title}
        </p>
        <p id={`${id}-description`} className="text-sm text-muted-foreground">
          {description}
        </p>
      </div>
      <div
        ref={group}
        role="radiogroup"
        aria-labelledby={`${id}-title`}
        aria-describedby={`${id}-description`}
        onKeyDown={onKeyDown}
        className="flex rounded-lg border border-border bg-raised p-0.5"
      >
        {choices.map(({ value: choice, label, Icon }, i) => {
          const checked = choice === value;
          return (
            <button
              key={choice}
              type="button"
              role="radio"
              aria-checked={checked}
              tabIndex={i === Math.max(current, 0) ? 0 : -1}
              onClick={() => onChange(choice)}
              className={cn(
                "flex h-8 items-center gap-2 rounded-md px-3 text-sm transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring pointer-coarse:h-11",
                checked
                  ? "bg-card text-foreground shadow-[0_1px_2px_rgb(0_0_0/0.06)]"
                  : "text-muted-foreground hover:text-foreground",
              )}
            >
              {Icon && <Icon aria-hidden="true" className="size-4 stroke-[1.5]" />}
              {label}
            </button>
          );
        })}
      </div>
    </div>
  );
}

/** A setting that's on or off. */
export function SwitchRow({
  title,
  description,
  checked,
  onChange,
  disabled,
}: {
  title: string;
  description: string;
  checked: boolean;
  onChange: (checked: boolean) => void;
  disabled?: boolean;
}) {
  const id = useId();
  return (
    <div className="flex items-center justify-between gap-4">
      <div className="min-w-0">
        <p id={`${id}-title`} className="text-sm font-medium text-foreground">
          {title}
        </p>
        <p id={`${id}-description`} className="text-sm text-muted-foreground">
          {description}
        </p>
      </div>
      <Switch
        checked={checked}
        onCheckedChange={onChange}
        disabled={disabled}
        labelledBy={`${id}-title`}
        describedBy={`${id}-description`}
      />
    </div>
  );
}
