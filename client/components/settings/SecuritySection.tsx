"use client";

import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { formatDistanceToNowStrict } from "date-fns";
import { Laptop, Smartphone } from "lucide-react";
import { toast } from "sonner";
import api from "@/lib/axios";
import { signOut } from "@/lib/auth";
import { apiErrorMessage } from "@/lib/errors";
import type { ApiResponse, ISession } from "@/types";
import { Skeleton } from "@/components/ui/skeleton";
import { ChangePasswordForm } from "./ChangePasswordForm";
import { SettingsSection, quietButtonClass } from "./SettingsSection";

const sessionsKey = ["auth", "sessions"] as const;

/** "Chrome on Windows" from a user-agent string, good enough to recognise a device. */
export function describeDevice(
  userAgent: string,
  platform: ISession["platform"],
): string {
  if (platform === "mobile" && !userAgent) return "Mobile app";
  const browser = /Edg\//.test(userAgent)
    ? "Edge"
    : /Firefox\//.test(userAgent)
      ? "Firefox"
      : /Chrome\//.test(userAgent)
        ? "Chrome"
        : /Safari\//.test(userAgent)
          ? "Safari"
          : null;
  const os = /Windows/.test(userAgent)
    ? "Windows"
    : /Android/.test(userAgent)
      ? "Android"
      : /iPhone|iPad/.test(userAgent)
        ? "iOS"
        : /Mac OS X/.test(userAgent)
          ? "macOS"
          : /Linux/.test(userAgent)
            ? "Linux"
            : null;
  if (browser && os) return `${browser} on ${os}`;
  return (
    browser ?? os ?? (platform === "mobile" ? "Mobile app" : "Unknown device")
  );
}

export function SecuritySection({
  hasPassword,
}: {
  hasPassword: boolean | undefined;
}) {
  const queryClient = useQueryClient();
  const [busy, setBusy] = useState<string | null>(null);

  const { data: sessions, isLoading } = useQuery({
    queryKey: sessionsKey,
    queryFn: async () => {
      const { data } = await api.get<ApiResponse<ISession[]>>("/auth/sessions");
      return data.data ?? [];
    },
  });

  async function endSession(session: ISession) {
    setBusy(session._id);
    try {
      await api.delete(`/auth/sessions/${session._id}`);
      void queryClient.invalidateQueries({ queryKey: sessionsKey });
    } catch (error) {
      toast.error(apiErrorMessage(error, "Couldn't sign that device out."));
    } finally {
      setBusy(null);
    }
  }

  const others = sessions?.filter((s) => !s.current) ?? [];

  return (
    <SettingsSection id="security" title="Password and devices">
      <div className="space-y-6">
        {hasPassword === false ? (
          <p className="text-sm text-muted-foreground">
            You sign in with Google, so there&apos;s no password to change.
          </p>
        ) : hasPassword ? (
          <ChangePasswordForm
            onChanged={() =>
              void queryClient.invalidateQueries({ queryKey: sessionsKey })
            }
          />
        ) : null}

        <div>
          <div className="flex items-center justify-between gap-4">
            <h3 className="text-sm font-medium text-foreground">
              Signed-in devices
            </h3>
            {others.length > 0 && (
              <button
                type="button"
                onClick={() => void signOut({ everywhere: true })}
                className={quietButtonClass}
              >
                Sign out everywhere
              </button>
            )}
          </div>
          {isLoading ? (
            <Skeleton className="mt-3 h-12 w-full rounded-lg bg-surface-container" />
          ) : (
            <ul
              className="mt-2 divide-y divide-surface-container"
              aria-label="Signed-in devices"
            >
              {sessions?.map((session) => {
                const Icon =
                  session.platform === "mobile" ? Smartphone : Laptop;
                return (
                  <li
                    key={session._id}
                    className="flex items-center gap-3 py-2.5"
                  >
                    <Icon className="w-4 h-4 shrink-0 text-muted-foreground" />
                    <div className="flex-1 min-w-0">
                      <p className="text-sm text-foreground truncate">
                        {describeDevice(session.userAgent, session.platform)}
                        {session.current && (
                          <span className="ml-2 text-xs text-brand-primary">
                            This device
                          </span>
                        )}
                      </p>
                      <p className="text-xs text-muted-foreground">
                        {session.ip ? `${session.ip} · ` : ""}Active{" "}
                        {formatDistanceToNowStrict(
                          new Date(session.lastUsedAt),
                          { addSuffix: true },
                        )}
                      </p>
                    </div>
                    {!session.current && (
                      <button
                        type="button"
                        onClick={() => void endSession(session)}
                        disabled={busy === session._id}
                        className={quietButtonClass}
                      >
                        {busy === session._id ? "Signing out…" : "Sign out"}
                      </button>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      </div>
    </SettingsSection>
  );
}
