import { redirect } from "next/navigation";
import { cookies } from "next/headers";
import { AuthShell } from "@/components/auth/AuthShell";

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

  return <AuthShell>{children}</AuthShell>;
}
