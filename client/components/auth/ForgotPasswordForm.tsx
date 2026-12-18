"use client";

import { useState } from "react";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import Link from "next/link";
import { toast } from "sonner";
import { Loader2 } from "lucide-react";

import api from "@/lib/axios";
import { apiErrorMessage } from "@/lib/errors";
import { forgotPasswordSchema, type ForgotPasswordFormData } from "@/validations";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Form,
  FormControl,
  FormField,
  FormItem,
  FormLabel,
  FormMessage,
} from "@/components/ui/form";

const linkClass =
  "rounded-sm font-medium text-foreground underline underline-offset-4 decoration-input hover:decoration-foreground";

export function ForgotPasswordForm() {
  // The server answers the same for every address, so this can't say whether it has an account
  const [sentTo, setSentTo] = useState<string | null>(null);

  const form = useForm<ForgotPasswordFormData>({
    resolver: zodResolver(forgotPasswordSchema),
    defaultValues: { email: "" },
  });
  const { isSubmitting } = form.formState;

  async function onSubmit(values: ForgotPasswordFormData) {
    try {
      await api.post("/auth/forgot-password", values);
      setSentTo(values.email);
    } catch (err: unknown) {
      toast.error(apiErrorMessage(err, "Couldn't send the link. Try again"));
    }
  }

  if (sentTo) {
    return (
      <div className="w-full max-w-sm" aria-live="polite">
        <h1 className="font-heading text-2xl font-semibold text-foreground">Check your email</h1>
        <p className="mt-2 text-sm text-subtle">
          If an account uses <span className="font-medium text-foreground">{sentTo}</span>,
          we&apos;ve sent it a link to choose a new password. The link expires in 30 minutes.
        </p>
        <p className="mt-6 text-sm text-subtle">
          Nothing arrived? Check your spam folder, or{" "}
          <button type="button" onClick={() => setSentTo(null)} className={linkClass}>
            try another address
          </button>
          .
        </p>
        <p className="mt-8 text-sm">
          <Link href="/login" className={linkClass}>
            Back to sign in
          </Link>
        </p>
      </div>
    );
  }

  return (
    <div className="w-full max-w-sm">
      <h1 className="font-heading text-2xl font-semibold text-foreground">Reset your password</h1>
      <p className="mt-1 text-sm text-subtle">
        Enter the email you signed up with and we&apos;ll send you a link.
      </p>

      <Form {...form}>
        <form
          method="post"
          onSubmit={form.handleSubmit(onSubmit)}
          className="mt-8 space-y-4"
          noValidate
        >
          <FormField
            control={form.control}
            name="email"
            render={({ field }) => (
              <FormItem className="space-y-1.5">
                <FormLabel>Email</FormLabel>
                <FormControl>
                  <Input type="email" autoComplete="email" autoFocus {...field} />
                </FormControl>
                <FormMessage className="text-xs text-destructive" />
              </FormItem>
            )}
          />

          <Button type="submit" disabled={isSubmitting} className="mt-2 w-full">
            {isSubmitting && <Loader2 className="animate-spin" />}
            {isSubmitting ? "Sending…" : "Send reset link"}
          </Button>
        </form>
      </Form>

      <p className="mt-8 text-sm text-subtle">
        Remembered it?{" "}
        <Link href="/login" className={linkClass}>
          Sign in
        </Link>
      </p>
    </div>
  );
}
