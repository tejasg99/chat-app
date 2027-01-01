"use client";

import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { formatDistanceToNowStrict } from "date-fns";
import { toast } from "sonner";
import api from "@/lib/axios";
import { apiErrorMessage, hasErrorCode } from "@/lib/errors";
import Link from "next/link";
import { ReasonDialog, type ReasonRequest } from "./ReasonDialog";
import { moderationLogKey } from "./ModerationLog";
import { AdminChatViewer, type AdminChatTarget } from "./AdminChatViewer";
import { cn } from "@/lib/utils";
import { photoSrc } from "@/lib/config";
import { openPhoto } from "@/components/chat/SealedImage";
import { buttonVariants } from "@/components/ui/button";
import type { ApiResponse, IAdminReport, ReportStatus } from "@/types";
import { Skeleton } from "@/components/ui/skeleton";

type Filter = ReportStatus | "all";

const FILTERS: { value: Filter; label: string }[] = [
  { value: "pending", label: "Open" },
  { value: "reviewed", label: "Reviewed" },
  { value: "resolved", label: "Resolved" },
  { value: "dismissed", label: "Dismissed" },
  { value: "all", label: "All" },
];

const REASONS: Record<IAdminReport["reason"], string> = {
  spam: "Spam",
  harassment: "Harassment",
  hate_speech: "Hate speech",
  inappropriate_content: "Inappropriate content",
  other: "Other",
};

const reportsKey = (filter: Filter) => ["admin", "reports", filter] as const;

const button = buttonVariants({ variant: "ghost", size: "sm" });

/** A reported photo from an encrypted chat: opened here, with the key the reporter gave */
function SealedPhoto({
  link,
  photoKey,
}: {
  link: string;
  photoKey: { info: string; mime: string };
}) {
  const [url, setUrl] = useState<string | null>(null);
  if (url) {
    // A blob made here, so next/image adds nothing
    // eslint-disable-next-line @next/next/no-img-element
    return <img src={url} alt="Reported photo" className="max-h-72 rounded-md" />;
  }
  return (
    <button
      type="button"
      className="underline"
      onClick={() =>
        openPhoto(link, photoKey)
          .then((blob) => setUrl(URL.createObjectURL(blob)))
          .catch(() => toast.error("Couldn't open the photo. Try again"))
      }
    >
      Show photo
    </button>
  );
}

/** Review reports, close them, and ban the people they're about. */
export function ReportsAdmin() {
  const queryClient = useQueryClient();
  const [filter, setFilter] = useState<Filter>("pending");
  const [busy, setBusy] = useState<string | null>(null);
  const [asking, setAsking] = useState<ReasonRequest | null>(null);
  /** Reporter emails an admin opened, by report id */
  const [revealed, setRevealed] = useState<Record<string, string>>({});
  const [reading, setReading] = useState<AdminChatTarget | null>(null);

  const { data, isLoading, isError, error } = useQuery({
    queryKey: reportsKey(filter),
    queryFn: async () => {
      const { data } = await api.get<
        ApiResponse<{
          reports: IAdminReport[];
          total: number;
          totalPages: number;
        }>
      >("/reports", {
        params: { limit: 50, ...(filter !== "all" && { status: filter }) },
      });
      return data.data!;
    },
  });

  async function act(
    key: string,
    action: () => Promise<unknown>,
    failure: string,
  ) {
    setBusy(key);
    try {
      await action();
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ["admin", "reports"] }),
        queryClient.invalidateQueries({ queryKey: moderationLogKey }),
      ]);
    } catch (error) {
      toast.error(apiErrorMessage(error, failure));
    } finally {
      setBusy(null);
    }
  }

  const setStatus = (report: IAdminReport, status: ReportStatus) =>
    act(
      report._id,
      () => api.patch(`/reports/${report._id}`, { status }),
      "Couldn't update the report. Try again",
    );

  const setBan = (report: IAdminReport, banned: boolean) => {
    const user = report.user;
    if (!user) return;
    setAsking({
      title: banned ? `Ban ${user.name}?` : `Unban ${user.name}?`,
      description: banned
        ? "They'll be signed out everywhere and can't sign in again until unbanned."
        : "They'll be able to sign in again.",
      confirmLabel: banned ? "Ban" : "Unban",
      required: banned,
      destructive: banned,
      onConfirm: (reason) =>
        act(
          report._id,
          async () => {
            const url = `/admin/users/${user._id}/ban`;
            await (banned
              ? api.post(url, { reason })
              : api.delete(url, { data: { reason } }));
            if (
              banned &&
              (report.status === "pending" || report.status === "reviewed")
            ) {
              await api.patch(`/reports/${report._id}`, {
                status: "resolved",
                note: `Banned ${user.name}`,
              });
            }
          },
          banned
            ? "Couldn't ban this user. Try again"
            : "Couldn't unban this user. Try again",
        ),
    });
  };

  const revealReporter = (report: IAdminReport) =>
    setAsking({
      title: "Open the reporter's email?",
      description:
        "Reporters' addresses stay hidden unless a moderator needs to contact them. Opening one is logged.",
      confirmLabel: "Show email",
      required: true,
      onConfirm: async (reason) => {
        try {
          const { data } = await api.post<ApiResponse<{ email: string }>>(
            `/admin/reports/${report._id}/reporter`,
            { reason },
          );
          setRevealed((r) => ({ ...r, [report._id]: data.data!.email }));
          void queryClient.invalidateQueries({ queryKey: moderationLogKey });
        } catch (err) {
          toast.error(
            apiErrorMessage(err, "Couldn't open the email. Try again"),
          );
        }
      },
    });

  const readChat = (report: IAdminReport) =>
    setAsking({
      title: "Read this chat?",
      description:
        "Opens the whole conversation, not only what was reported. Only for moderation, and logged.",
      confirmLabel: "Read chat",
      required: true,
      onConfirm: (reason) =>
        setReading({
          kind: "chat",
          chatId: report.chatId!,
          title: `Chat of ${report.user?.name ?? "the reported message"}`,
          reason,
        }),
    });

  const readUserChats = (report: IAdminReport) =>
    setAsking({
      title: `See ${report.user!.name}'s chats?`,
      description:
        "Lists every chat they're in, and lets you read them. Only for moderation, and logged.",
      confirmLabel: "Show chats",
      required: true,
      onConfirm: (reason) =>
        setReading({ kind: "user", userId: report.user!._id, name: report.user!.name, reason }),
    });

  if (hasErrorCode(error, "two_factor_required")) {
    return (
      <p className="text-sm text-foreground">
        {apiErrorMessage(error, "Moderation tools need two-step sign-in")}.{" "}
        <Link
          href="/settings#two-step-title"
          className="underline underline-offset-4"
        >
          Go to Settings
        </Link>
      </p>
    );
  }

  return (
    <div>
      <div
        role="tablist"
        aria-label="Report status"
        className="flex flex-wrap gap-1 mb-4"
      >
        {FILTERS.map((f) => (
          <button
            key={f.value}
            role="tab"
            aria-selected={filter === f.value}
            onClick={() => setFilter(f.value)}
            className={cn(
              "h-8 rounded-lg px-3 text-sm transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring",
              filter === f.value
                ? "bg-raised text-foreground"
                : "text-muted-foreground hover:text-foreground",
            )}
          >
            {f.label}
          </button>
        ))}
      </div>

      {isLoading ? (
        <div className="space-y-3">
          {[0, 1, 2].map((i) => (
            <Skeleton key={i} className="h-28 w-full rounded-2xl" />
          ))}
        </div>
      ) : isError ? (
        <p className="text-sm text-destructive">
          Couldn&apos;t load reports. Reload to try again
        </p>
      ) : data && data.reports.length > 0 ? (
        <ul className="space-y-3">
          {data.reports.map((report) => {
            const open =
              report.status === "pending" || report.status === "reviewed";
            return (
              <li
                key={report._id}
                className="rounded-2xl border border-border bg-card p-5"
              >
                <div className="flex flex-wrap items-baseline justify-between gap-2">
                  <p className="text-sm font-semibold text-foreground">
                    {REASONS[report.reason]}{" "}
                    <span className="font-normal text-muted-foreground">
                      · {report.targetType === "message" ? "message" : "user"} ·{" "}
                      {report.status}
                    </span>
                  </p>
                  <span className="text-xs text-muted-foreground">
                    {formatDistanceToNowStrict(new Date(report.createdAt), {
                      addSuffix: true,
                    })}
                  </span>
                </div>

                <dl className="mt-3 grid gap-x-4 gap-y-1 text-sm sm:grid-cols-[auto_1fr]">
                  <dt className="text-muted-foreground">Reported</dt>
                  <dd className="text-foreground">
                    {report.user ? (
                      <>
                        {report.user.name}{" "}
                        <span className="text-muted-foreground">
                          {report.user.email}
                        </span>
                        {report.user.isBanned && (
                          <span className="ml-2 text-xs font-medium text-destructive">
                            Banned
                          </span>
                        )}
                        {report.user.isDeleted && (
                          <span className="ml-2 text-xs text-muted-foreground">
                            Deleted
                          </span>
                        )}
                      </>
                    ) : (
                      "Unknown"
                    )}
                  </dd>
                  {report.message && (
                    <>
                      <dt className="text-muted-foreground">Message</dt>
                      <dd className="text-foreground whitespace-pre-wrap break-words">
                        {report.message.isDeleted ? (
                          <span className="text-muted-foreground">
                            {report.evidence.length > 0
                              ? "Deleted since. The copy below is kept for this report."
                              : "Deleted"}
                          </span>
                        ) : report.evidence.at(-1)?.photoKey ? (
                          <SealedPhoto
                            link={report.message.content}
                            photoKey={report.evidence.at(-1)!.photoKey!}
                          />
                        ) : report.message.type === "image" ? (
                          <a
                            href={photoSrc(report.message.content)}
                            target="_blank"
                            rel="noreferrer"
                            className="underline"
                          >
                            Image
                          </a>
                        ) : (
                          report.message.content
                        )}
                      </dd>
                    </>
                  )}
                  {report.evidence.length > 0 && (
                    <>
                      <dt className="text-muted-foreground">Context</dt>
                      <dd>
                        <ol className="space-y-1 rounded-md border border-border p-2">
                          {report.evidence.map((e) => (
                            <li
                              key={e.messageId}
                              className={
                                e.reported
                                  ? "rounded bg-destructive/10 px-1.5 py-0.5"
                                  : "px-1.5 py-0.5"
                              }
                            >
                              <span className="font-medium text-foreground">
                                {e.sender.name || "Deleted account"}
                              </span>{" "}
                              <span className="text-xs text-muted-foreground">
                                {new Date(e.sentAt).toLocaleString()}
                                {e.editedAt && " · edited"}
                                {e.reported && " · reported"}
                              </span>
                              <div className="whitespace-pre-wrap break-words text-foreground">
                                {e.type === "encrypted" ? (
                                  <span className="text-muted-foreground">
                                    Encrypted. The reporter&apos;s device
                                    didn&apos;t show it
                                  </span>
                                ) : e.type === "image" ? (
                                  e.content && e.photoKey ? (
                                    <SealedPhoto
                                      link={e.content}
                                      photoKey={e.photoKey}
                                    />
                                  ) : e.content ? (
                                    <a
                                      href={photoSrc(e.content)}
                                      target="_blank"
                                      rel="noreferrer"
                                      className="underline"
                                    >
                                      Photo
                                    </a>
                                  ) : (
                                    <span className="text-muted-foreground">
                                      Photo (gone)
                                    </span>
                                  )
                                ) : (
                                  e.content
                                )}
                              </div>
                            </li>
                          ))}
                        </ol>
                      </dd>
                    </>
                  )}
                  {report.description && (
                    <>
                      <dt className="text-muted-foreground">Details</dt>
                      <dd className="text-foreground">{report.description}</dd>
                    </>
                  )}
                  <dt className="text-muted-foreground">By</dt>
                  <dd className="text-foreground">
                    {report.reportedBy?.name ?? "Unknown"}
                    {report.reportedBy &&
                      (revealed[report._id] ? (
                        <span className="ml-2 text-muted-foreground">
                          {revealed[report._id]}
                        </span>
                      ) : (
                        <button
                          type="button"
                          onClick={() => revealReporter(report)}
                          className="ml-2 rounded-sm text-xs text-muted-foreground underline-offset-4 hover:text-foreground hover:underline"
                        >
                          Show email
                        </button>
                      ))}
                  </dd>
                </dl>

                <div className="mt-4 flex flex-wrap gap-1">
                  {open && (
                    <>
                      <button
                        className={button}
                        disabled={busy === report._id}
                        onClick={() => void setStatus(report, "resolved")}
                      >
                        Mark resolved
                      </button>
                      <button
                        className={button}
                        disabled={busy === report._id}
                        onClick={() => void setStatus(report, "dismissed")}
                      >
                        Dismiss
                      </button>
                    </>
                  )}
                  {report.chatId && (
                    <button className={button} onClick={() => readChat(report)}>
                      Read chat
                    </button>
                  )}
                  {report.user && (
                    <button className={button} onClick={() => readUserChats(report)}>
                      Their chats
                    </button>
                  )}
                  {report.user && !report.user.isDeleted && (
                    <button
                      className={cn(
                        button,
                        !report.user.isBanned && "text-destructive",
                      )}
                      disabled={busy === report._id}
                      onClick={() =>
                        void setBan(report, !report.user!.isBanned)
                      }
                    >
                      {report.user.isBanned ? "Unban" : "Ban user"}
                    </button>
                  )}
                </div>
              </li>
            );
          })}
        </ul>
      ) : (
        <p className="text-sm text-muted-foreground">Nothing here.</p>
      )}
      <ReasonDialog request={asking} onClose={() => setAsking(null)} />
      <AdminChatViewer
        target={reading}
        onClose={() => setReading(null)}
        onLogged={() => void queryClient.invalidateQueries({ queryKey: moderationLogKey })}
      />
    </div>
  );
}
