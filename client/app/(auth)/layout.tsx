import { redirect } from "next/navigation";
import { cookies } from "next/headers";
import { Wordmark } from "@/components/brand/Wordmark";
import { AuthPreview } from "@/components/auth/AuthPreview";

export default async function AuthLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  // Server-side guard: already signed in → skip auth pages.
  // hasSession is set by the API next to the httpOnly refresh cookie.
  const cookieStore = await cookies();
  if (cookieStore.get("hasSession")?.value === "1") {
    redirect("/chats");
  }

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
