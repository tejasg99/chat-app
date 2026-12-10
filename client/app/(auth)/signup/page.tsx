import type { Metadata } from "next";
import { SignupForm } from "@/components/auth/SignupForm";

export const metadata: Metadata = {
  title: "Create an account · Chat2vent",
  description: "Create a Chat2vent account",
};

export default function SignupPage() {
  return <SignupForm />;
}
