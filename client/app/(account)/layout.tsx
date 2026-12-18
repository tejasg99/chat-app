import { AuthShell } from "@/components/auth/AuthShell";

/**
 * Pages opened from links we email (verify, reset). Unlike (auth), they work
 * whether or not this browser is signed in: the link may be opened anywhere.
 */
export default function AccountLinkLayout({ children }: { children: React.ReactNode }) {
  return <AuthShell>{children}</AuthShell>;
}
