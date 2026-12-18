import { Wordmark } from "@/components/brand/Wordmark";
import { AuthPreview } from "@/components/auth/AuthPreview";

/** The split auth page: form on the left, the product drawn in code on the right. */
export function AuthShell({ children }: { children: React.ReactNode }) {
  return (
    <div className="flex min-h-screen bg-sidebar">
      {/* Form */}
      <div className="flex w-full flex-col px-6 py-8 sm:px-12 lg:w-1/2 xl:w-2/5">
        <Wordmark />
        <div className="flex flex-1 items-center justify-center py-12">{children}</div>
      </div>

      {/* Product, drawn in code */}
      <div className="hidden flex-1 flex-col items-center justify-center gap-10 border-l border-border bg-background px-12 lg:flex">
        <div className="max-w-md">
          <h2 className="font-heading text-3xl leading-tight font-medium text-foreground">
            Direct messages and group chats, in real time
          </h2>
          <p className="mt-3 text-base text-subtle">
            Talk one to one or with up to 50 people. Reply to a message, react to it, share photos and
            see when it&apos;s been read.
          </p>
        </div>
        <AuthPreview />
      </div>
    </div>
  );
}
