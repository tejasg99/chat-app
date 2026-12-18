import type { Metadata } from "next";
import { VerifyEmail } from "@/components/auth/VerifyEmail";

export const metadata: Metadata = {
  title: "Verify your email · Chat2vent",
  // The token is in the URL fragment, but keep the page itself out of search results
  robots: { index: false },
};

export default function VerifyEmailPage() {
  return <VerifyEmail />;
}
