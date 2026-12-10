import type { Metadata } from "next";
import { LoginForm } from "@/components/auth/LoginForm";

export const metadata: Metadata = {
  title: "Sign in · Chat2vent",
  description: "Sign in to Chat2vent",
};

export default function LoginPage() {
  return <LoginForm />;
}
