"use client";

import { useState } from "react";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import Link from "next/link";
import { toast } from "sonner";
import { apiErrorMessage } from "@/lib/errors";
import { Loader2 } from "lucide-react";
import { z } from "@/lib/zod";

import { PASSWORD_MIN_LENGTH, signupSchema } from "@/validations";
import api from "@/lib/axios";

import { Button, buttonVariants } from "@/components/ui/button";
import { GoogleButton, OrDivider, PasswordInput } from "./parts";
import { Input } from "@/components/ui/input";
import {
  Form,
  FormControl,
  FormField,
  FormItem,
  FormLabel,
  FormMessage,
} from "@/components/ui/form";

// ─── Extended schema (client-side only) ───────────────────────────────────────
// confirmPassword is validated here but never sent to the API.
const signupFormSchema = signupSchema
  .extend({
    confirmPassword: z.string().min(1, "Enter your password again"),
  })
  .refine((data) => data.password === data.confirmPassword, {
    message: "The passwords don't match",
    path: ["confirmPassword"],
  });

type SignupFormData = z.infer<typeof signupFormSchema>;

export function SignupForm() {
  // Set once the server took the sign-up. It answers the same whether or not the
  // address already has an account, so this screen can't say which either.
  const [sentTo, setSentTo] = useState<string | null>(null);

  const form = useForm<SignupFormData>({
    resolver: zodResolver(signupFormSchema),
    defaultValues: { name: "", email: "", password: "", confirmPassword: "" },
  });

  const { isSubmitting } = form.formState;

  async function onSubmit(values: SignupFormData) {
    try {

      // Strip confirmPassword — backend doesn't accept it
      const payload = { name: values.name, email: values.email, password: values.password };

      await api.post("/auth/signup", payload);
      setSentTo(values.email);
    } catch (err: unknown) {
      toast.error(apiErrorMessage(err, "Couldn't create your account. Try again"));
    }
  }

  if (sentTo) {
    return (
      <div className="w-full max-w-sm" aria-live="polite">
        <h1 className="font-heading text-2xl font-semibold text-foreground">Check your email</h1>
        <p className="mt-2 text-sm text-subtle">
          We&apos;ve sent a link to <span className="font-medium text-foreground">{sentTo}</span>.
          Open it to finish creating your account, then sign in.
        </p>
        <p className="mt-2 text-sm text-subtle">
          Nothing there after a few minutes? Check your spam folder. If you already had an account
          with this address, the email tells you how to get back in.
        </p>
        <Link href="/login" className={buttonVariants({ variant: "secondary", className: "mt-8 w-full" })}>
          Go to sign in
        </Link>
      </div>
    );
  }

  return (
    <div className="w-full max-w-sm">
      <h1 className="font-heading text-2xl font-semibold text-foreground">Create an account</h1>
      <p className="mt-1 text-sm text-subtle">
        Already have one?{" "}
        <Link
          href="/login"
          className="rounded-sm font-medium text-foreground underline underline-offset-4 decoration-input hover:decoration-foreground"
        >
          Sign in
        </Link>
      </p>

      <Form {...form}>
        <form method="post" onSubmit={form.handleSubmit(onSubmit)} className="mt-8 space-y-4" noValidate>
          <FormField
            control={form.control}
            name="name"
            render={({ field }) => (
              <FormItem className="space-y-1.5">
                <FormLabel>Name</FormLabel>
                <FormControl>
                  <Input autoComplete="name" {...field} />
                </FormControl>
                <FormMessage className="text-xs text-destructive" />
              </FormItem>
            )}
          />

          <FormField
            control={form.control}
            name="email"
            render={({ field }) => (
              <FormItem className="space-y-1.5">
                <FormLabel>Email</FormLabel>
                <FormControl>
                  <Input type="email" autoComplete="email" {...field} />
                </FormControl>
                <FormMessage className="text-xs text-destructive" />
              </FormItem>
            )}
          />

          <FormField
            control={form.control}
            name="password"
            render={({ field }) => (
              <FormItem className="space-y-1.5">
                <FormLabel>Password</FormLabel>
                <FormControl>
                  <PasswordInput
                    autoComplete="new-password"
                    aria-describedby="password-hint"
                    {...field}
                  />
                </FormControl>
                <p id="password-hint" className="text-xs text-muted-foreground">
                  At least {PASSWORD_MIN_LENGTH} characters, and not one that&apos;s been in a data breach
                </p>
                <FormMessage className="text-xs text-destructive" />
              </FormItem>
            )}
          />

          <FormField
            control={form.control}
            name="confirmPassword"
            render={({ field }) => (
              <FormItem className="space-y-1.5">
                <FormLabel>Confirm password</FormLabel>
                <FormControl>
                  <PasswordInput autoComplete="new-password" {...field} />
                </FormControl>
                <FormMessage className="text-xs text-destructive" />
              </FormItem>
            )}
          />

          <Button type="submit" disabled={isSubmitting} className="mt-2 w-full">
            {isSubmitting && <Loader2 className="animate-spin" />}
            {isSubmitting ? "Creating account…" : "Create account"}
          </Button>
        </form>
      </Form>

      <OrDivider />
      <GoogleButton />
    </div>
  );
}
