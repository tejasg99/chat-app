"use client";

import { useEffect, useState } from "react";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { toast } from "sonner";
import { Eye, EyeOff, Loader2, MessageCircle } from "lucide-react";

import { loginSchema, LoginFormData } from "@/validations";
import api from "@/lib/axios";
import { GOOGLE_AUTH_URL } from "@/lib/config";
import { startSession } from "@/lib/auth";
import { ApiResponse, IUser } from "@/types";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Form,
  FormControl,
  FormField,
  FormItem,
  FormMessage,
} from "@/components/ui/form";

export function LoginForm() {
  const router = useRouter();
  const [showPassword, setShowPassword] = useState(false);

  const form = useForm<LoginFormData>({
    resolver: zodResolver(loginSchema),
    defaultValues: { email: "", password: "" },
  });

  const { isSubmitting } = form.formState;

  // Google sign-in failures come back as /login?error=...
  useEffect(() => {
    const error = new URLSearchParams(window.location.search).get("error");
    if (!error) return;
    toast.error(
      error === "google_unverified"
        ? "Your Google email isn't verified, so it can't be used to sign in."
        : "Google sign-in didn't complete. Please try again.",
    );
  }, []);

  async function onSubmit(values: LoginFormData) {
    try {
      const { data } = await api.post<
        ApiResponse<{ user: IUser; accessToken: string }>
      >("/auth/login", values);

      if (!data.data) throw new Error(data.message);

      startSession(data.data.accessToken, data.data.user);
      toast.success(`Welcome back, ${data.data.user.name}!`);
      router.push("/chats");
    } catch (err: unknown) {
      const message =
        (err as { response?: { data?: { message?: string } } })?.response?.data
          ?.message ?? "Login failed. Please try again.";
      toast.error(message);
    }
  }

  function handleGoogleLogin() {
    window.location.href = GOOGLE_AUTH_URL;
  }

  return (
    <div className="w-full max-w-md">
      {/* ── Brand mark ── */}
      <div className="flex items-center gap-3 mb-10">
        <div className="w-10 h-10 rounded-xl bg-brand-primary flex items-center justify-center">
          <MessageCircle className="w-5 h-5 text-on-primary" />
        </div>
        <span className="font-heading text-xl font-bold text-foreground">
          Chat2vent
        </span>
      </div>

      {/* ── Heading ── */}
      <div className="mb-8">
        <h1 className="font-heading text-3xl font-800 text-foreground mb-2">
          Welcome back
        </h1>
        <p className="text-muted-foreground text-sm">
          Sign in to continue your conversations.
        </p>
      </div>

      {/* ── Form ── */}
      <Form {...form}>
        <form onSubmit={form.handleSubmit(onSubmit)} className="space-y-5">
          {/* Email */}
          <FormField
            control={form.control}
            name="email"
            render={({ field }) => (
              <FormItem className="space-y-1.5">
                <Label className="text-sm font-medium text-foreground">
                  Email address
                </Label>
                <FormControl>
                  <Input
                    type="email"
                    placeholder="you@example.com"
                    autoComplete="email"
                    className="
                      h-12 px-4
                      bg-surface-container-highest
                      border-0
                      rounded-xl
                      text-foreground
                      placeholder:text-muted-foreground
                      focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-0
                      transition-smooth
                    "
                    {...field}
                  />
                </FormControl>
                <FormMessage className="text-xs text-destructive" />
              </FormItem>
            )}
          />

          {/* Password */}
          <FormField
            control={form.control}
            name="password"
            render={({ field }) => (
              <FormItem className="space-y-1.5">
                <Label className="text-sm font-medium text-foreground">
                  Password
                </Label>
                <FormControl>
                  <div className="relative">
                    <Input
                      type={showPassword ? "text" : "password"}
                      placeholder="Enter your password"
                      autoComplete="current-password"
                      className="
                        h-12 px-4 pr-12
                        bg-surface-container-highest
                        border-0
                        rounded-xl
                        text-foreground
                        placeholder:text-muted-foreground
                        focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-0
                        transition-smooth
                      "
                      {...field}
                    />
                    <button
                      type="button"
                      onClick={() => setShowPassword((p) => !p)}
                      className="
                        absolute right-4 top-1/2 -translate-y-1/2
                        text-muted-foreground hover:text-foreground
                        transition-smooth
                      "
                      aria-label={
                        showPassword ? "Hide password" : "Show password"
                      }
                    >
                      {showPassword ? (
                        <EyeOff className="w-4 h-4" />
                      ) : (
                        <Eye className="w-4 h-4" />
                      )}
                    </button>
                  </div>
                </FormControl>
                <FormMessage className="text-xs text-destructive" />
              </FormItem>
            )}
          />

          {/* Submit */}
          <Button
            type="submit"
            disabled={isSubmitting}
            className="
              w-full h-12 mt-2
              bg-brand-primary hover:bg-brand-secondary-container
              text-on-primary
              rounded-full
              font-medium
              transition-smooth
              focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2
            "
          >
            {isSubmitting ? (
              <>
                <Loader2 className="w-4 h-4 animate-spin mr-2" />
                Signing in…
              </>
            ) : (
              "Sign in"
            )}
          </Button>
        </form>
      </Form>

      {/* ── Divider ── */}
      <div className="flex items-center gap-4 my-6">
        <div className="flex-1 h-px bg-surface-container-high" />
        <span className="text-xs text-muted-foreground font-medium">or</span>
        <div className="flex-1 h-px bg-surface-container-high" />
      </div>

      {/* ── Google OAuth ── */}
      <Button
        type="button"
        variant="outline"
        onClick={handleGoogleLogin}
        className="
          w-full h-12
          bg-surface-container-lowest
          border-0 border-ghost
          rounded-full
          text-foreground font-medium
          hover:bg-surface-container-low
          transition-smooth
          focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2
        "
      >
        {/* Google SVG logo */}
        <svg className="w-5 h-5 mr-2" viewBox="0 0 24 24" aria-hidden="true">
          <path
            d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92c-.26 1.37-1.04 2.53-2.21 3.31v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.09z"
            fill="#4285F4"
          />
          <path
            d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z"
            fill="#34A853"
          />
          <path
            d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.07H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.93l2.85-2.22.81-.62z"
            fill="#FBBC05"
          />
          <path
            d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.07l3.66 2.84c.87-2.6 3.3-4.53 6.16-4.53z"
            fill="#EA4335"
          />
        </svg>
        Continue with Google
      </Button>

      {/* ── Footer ── */}
      <p className="text-center text-sm text-muted-foreground mt-8">
        Don&apos;t have an account?{" "}
        <Link
          href="/signup"
          className="text-brand-primary font-medium hover:underline underline-offset-4 transition-smooth"
        >
          Sign up
        </Link>
      </p>
    </div>
  );
}
