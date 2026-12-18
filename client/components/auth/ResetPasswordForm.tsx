"use client";

import { useEffect, useState } from "react";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { Loader2 } from "lucide-react";

import api from "@/lib/axios";
import { endSession } from "@/lib/auth";
import { apiErrorMessage } from "@/lib/errors";
import { takeLinkToken } from "@/lib/linkToken";
import { resetPasswordSchema, type ResetPasswordFormData } from "@/validations";
import { Button, buttonVariants } from "@/components/ui/button";
import { PasswordInput } from "./parts";
import {
  Form,
  FormControl,
  FormField,
  FormItem,
  FormLabel,
  FormMessage,
} from "@/components/ui/form";

/** undefined while the link is read, null when it has no token */
type Token = string | null | undefined;

export function ResetPasswordForm() {
  const router = useRouter();
  const [token, setToken] = useState<Token>(undefined);
  const [linkError, setLinkError] = useState<string | null>(null);

  // Reading the address bar can only happen once the page has mounted
  // eslint-disable-next-line react-hooks/set-state-in-effect
  useEffect(() => setToken(takeLinkToken()), []);

  const form = useForm<ResetPasswordFormData>({
    resolver: zodResolver(resetPasswordSchema),
    defaultValues: { password: "", confirm: "" },
  });
  const { isSubmitting } = form.formState;

  async function onSubmit(values: ResetPasswordFormData) {
    try {
      await api.post("/auth/reset-password", { token, password: values.password });
      // Every session ended on the server, this browser's too
      endSession();
      toast.success("Password changed. Sign in with your new password.");
      router.replace("/login");
    } catch (err: unknown) {
      const status = (err as { response?: { status?: number } })?.response?.status;
      const message = apiErrorMessage(err, "Couldn't reset your password. Try again");
      if (status === 400) setLinkError(message);
      else toast.error(message);
    }
  }

  if (token === undefined) return null;

  if (token === null || linkError) {
    return (
      <div className="w-full max-w-sm">
        <h1 className="font-heading text-2xl font-semibold text-foreground">
          This link doesn&apos;t work
        </h1>
        <p className="mt-2 text-sm text-subtle">
          {linkError ?? "This link is invalid or has expired"}. Reset links work once and expire
          after 30 minutes.
        </p>
        <Link href="/forgot-password" className={buttonVariants({ className: "mt-8 w-full" })}>
          Get a new link
        </Link>
      </div>
    );
  }

  return (
    <div className="w-full max-w-sm">
      <h1 className="font-heading text-2xl font-semibold text-foreground">
        Choose a new password
      </h1>
      <p className="mt-1 text-sm text-subtle">
        You&apos;ll be signed out everywhere and can sign in again with the new one.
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
            name="password"
            render={({ field }) => (
              <FormItem className="space-y-1.5">
                <FormLabel>New password</FormLabel>
                <FormControl>
                  <PasswordInput autoComplete="new-password" autoFocus {...field} />
                </FormControl>
                <FormMessage className="text-xs text-destructive" />
              </FormItem>
            )}
          />

          <FormField
            control={form.control}
            name="confirm"
            render={({ field }) => (
              <FormItem className="space-y-1.5">
                <FormLabel>Confirm new password</FormLabel>
                <FormControl>
                  <PasswordInput autoComplete="new-password" {...field} />
                </FormControl>
                <FormMessage className="text-xs text-destructive" />
              </FormItem>
            )}
          />

          <Button type="submit" disabled={isSubmitting} className="mt-2 w-full">
            {isSubmitting && <Loader2 className="animate-spin" />}
            {isSubmitting ? "Saving…" : "Set new password"}
          </Button>
        </form>
      </Form>
    </div>
  );
}
