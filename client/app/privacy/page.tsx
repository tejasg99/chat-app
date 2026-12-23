import type { Metadata } from "next";
import Link from "next/link";
import { ArrowLeft } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Wordmark } from "@/components/brand/Wordmark";

export const metadata: Metadata = {
  title: "Privacy · Chat2vent",
};

/*
 * What Chat2vent keeps and for how long (S37). Keep in step with docs/deployment.md
 * ("Backups and retention") and the server: utils/timer.ts, report.repository.ts
 * (EVIDENCE_RETENTION_DAYS), session.service.ts (SESSION_MAX_AGE_MS).
 */

const KEPT: { what: string; how: string }[] = [
  {
    what: "Your account",
    how: "Until you delete it. Then your name, email, photo and sign-in details are removed, and the account shows as “Deleted account”.",
  },
  {
    what: "Messages and photos",
    how: "Until they're deleted for everyone, or their chat's disappearing timer runs out. When you delete your account you can choose to delete everything you sent as well. Otherwise it stays, from “Deleted account”.",
  },
  {
    what: "Encrypted chats",
    how: "We hold your messages and a backup of their keys, both encrypted so that only your devices or your recovery phrase can open them. Your devices' public keys are kept while they're signed in, and are deleted with your account. In encrypted groups the name and photo are encrypted too, but we know who is in them and who the admins are. If you report an encrypted message, your device shows our moderators what it said.",
  },
  {
    what: "Disappearing messages",
    how: "Deleted from our database within about a minute of their time running out, photos included. Your devices remove them on time too.",
  },
  {
    what: "“Delete for me” and cleared chats",
    how: "Hidden from you on every device. The others in the chat keep their copy.",
  },
  {
    what: "Sessions (signed-in devices)",
    how: "End after 7 days without use, and after 90 days at most. Each one notes the device, browser and network address it signed in from, and is deleted when it ends.",
  },
  {
    what: "Reports",
    how: "A report keeps a copy of the reported message and the 5 before it, visible only to moderators, so deleting can't hide abuse. The copy is deleted 90 days after the report is closed. The report itself (who, why, what was decided) is kept.",
  },
  {
    what: "Moderation log",
    how: "Bans and other moderator actions are recorded, with the reason, and kept.",
  },
  {
    what: "Server logs",
    how: "Record requests (path, status, account id) for troubleshooting, not message text. They're kept for a short time by our host.",
  },
  {
    what: "Backups",
    how: "Database backups are kept for 7 days or more. Something deleted stays in them until they rotate out, and is never restored into the live app except to recover from a failure.",
  },
];

export default function PrivacyPage() {
  return (
    <div className="h-full min-h-screen w-full overflow-y-auto bg-background">
      <main className="mx-auto max-w-2xl space-y-8 px-4 py-6 sm:py-10">
        <div className="flex items-center gap-2">
          <Button variant="ghost" size="icon" asChild>
            <Link href="/settings" aria-label="Back to settings">
              <ArrowLeft />
            </Link>
          </Button>
          <Wordmark />
        </div>

        <header className="space-y-2">
          <h1 className="font-heading text-2xl font-semibold text-foreground">
            What we keep, and for how long
          </h1>
          <p className="text-sm text-subtle">
            Our server can read messages in chats and groups that aren&apos;t
            encrypted, so we keep as little as we can and delete it when you
            ask. In encrypted ones it can&apos;t read messages or photos, only
            who wrote to whom, when, how large it was, and reactions.
          </p>
        </header>

        <dl className="divide-y divide-border rounded-xl border border-border bg-card">
          {KEPT.map(({ what, how }) => (
            <div key={what} className="space-y-1 px-4 py-3">
              <dt className="text-sm font-medium text-foreground">{what}</dt>
              <dd className="text-sm text-muted-foreground">{how}</dd>
            </div>
          ))}
        </dl>

        <section className="space-y-2">
          <h2 className="text-base font-semibold text-foreground">
            What deleting can&apos;t do
          </h2>
          <p className="text-sm text-muted-foreground">
            Deleting a message, clearing a chat or a disappearing timer removes
            it from the app. None of it stops someone who already took a
            screenshot, copied the text or saved a photo.
          </p>
        </section>

        <section className="space-y-2">
          <h2 className="text-base font-semibold text-foreground">Your copy</h2>
          <p className="text-sm text-muted-foreground">
            In{" "}
            <Link
              href="/settings#data"
              className="underline underline-offset-2"
            >
              Settings, Your data
            </Link>
            , you can download everything your account holds about you.
          </p>
        </section>
      </main>
    </div>
  );
}
