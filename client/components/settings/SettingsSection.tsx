import { cn } from "@/lib/utils";
import { buttonVariants } from "@/components/ui/button";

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
        "rounded-2xl border bg-card p-5 sm:p-6",
        tone === "danger" ? "border-destructive/30" : "border-border",
      )}
    >
      <h2
        id={`${id}-title`}
        className={cn(
          "text-base font-semibold",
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

/** Inputs use the Input defaults; kept so call sites stay simple */
export const fieldClass = "";

export const primaryButtonClass = buttonVariants({ variant: "default", size: "sm" });

export const quietButtonClass = buttonVariants({ variant: "ghost", size: "sm" });
