import { cn } from "@/lib/utils";

interface SettingsSectionProps {
  id: string;
  title: string;
  description?: string;
  children: React.ReactNode;
  tone?: "default" | "danger";
}

/** One titled block on the settings page. */
export function SettingsSection({
  id,
  title,
  description,
  children,
  tone = "default",
}: SettingsSectionProps) {
  return (
    <section
      aria-labelledby={`${id}-title`}
      className={cn(
        "rounded-2xl bg-surface-container-lowest p-5 sm:p-6",
        tone === "danger" && "ring-1 ring-destructive/30",
      )}
    >
      <h2
        id={`${id}-title`}
        className={cn(
          "font-heading text-base font-semibold",
          tone === "danger" ? "text-destructive" : "text-foreground",
        )}
      >
        {title}
      </h2>
      {description && (
        <p className="mt-1 text-sm text-muted-foreground">{description}</p>
      )}
      <div className="mt-4">{children}</div>
    </section>
  );
}

export const fieldClass =
  "h-10 px-3 bg-surface-container-highest border-0 rounded-lg text-foreground placeholder:text-muted-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-0";

export const primaryButtonClass =
  "h-9 rounded-lg px-4 bg-brand-primary hover:bg-brand-secondary-container text-on-primary text-sm font-medium disabled:opacity-50";

export const quietButtonClass =
  "h-9 rounded-lg px-3 text-sm text-foreground hover:bg-surface-container-low disabled:opacity-50";
