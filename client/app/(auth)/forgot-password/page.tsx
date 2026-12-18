import type { Metadata } from "next";
import { ForgotPasswordForm } from "@/components/auth/ForgotPasswordForm";

export const metadata: Metadata = {
  title: "Reset your password · Chat2vent",
  description: "Get a link to reset your Chat2vent password",
};

export default function ForgotPasswordPage() {
  return <ForgotPasswordForm />;
}
