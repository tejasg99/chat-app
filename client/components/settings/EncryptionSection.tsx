"use client";

import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { chatKeys } from "@/lib/chatCache";
import { encryption, pokeEncryption } from "@/lib/encryption";
import { refetchLatest } from "@/lib/liveQuery";
import { useAuthStore } from "@/stores/authStore";
import { useEncryptionStore } from "@/stores/encryptionStore";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { ConfirmItsYouDialog } from "./ConfirmItsYouDialog";
import { SettingsSection, primaryButtonClass, quietButtonClass } from "./SettingsSection";

/** What a new phrase is for */
type Purpose = "setup" | "restart" | "change";

const codeOf = (error: unknown) => (error as { code?: string }).code;
const say = (error: unknown) => toast.error((error as Error).message || "That didn't work. Try again");

/** Shows a new phrase, then checks that it was written down before anything depends on it. */
function NewPhrase({
  purpose,
  phrase,
  busy,
  onConfirmed,
  onCancel,
}: {
  purpose: Purpose;
  phrase: string;
  busy: boolean;
  onConfirmed: () => void;
  onCancel: () => void;
}) {
  const words = phrase.split(" ");
  const [asked] = useState(() => {
    const first = Math.floor(Math.random() * 6);
    return [first, first + 1 + Math.floor(Math.random() * (11 - first))];
  });
  const [checking, setChecking] = useState(false);
  const [answers, setAnswers] = useState(["", ""]);
  const [error, setError] = useState<string | null>(null);

  if (!checking) {
    return (
      <div className="space-y-4">
        <p className="text-sm text-foreground">
          Write these 12 words down, in order, or save them in a password manager.{" "}
          {purpose === "change" && "They replace your old phrase, which stops working. "}
          We can&apos;t show them again, and we can&apos;t reset them.
        </p>
        <ol
          aria-label="Recovery phrase"
          className="grid list-inside list-decimal grid-cols-2 gap-x-6 gap-y-1 rounded-lg bg-raised p-4 font-mono text-sm text-foreground sm:grid-cols-3"
        >
          {words.map((word, i) => (
            <li key={i}>{word}</li>
          ))}
        </ol>
        <div className="flex flex-wrap gap-2">
          <button type="button" className={primaryButtonClass} onClick={() => setChecking(true)}>
            I&apos;ve saved them
          </button>
          <button
            type="button"
            className={quietButtonClass}
            onClick={() =>
              void navigator.clipboard
                ?.writeText(phrase)
                .then(() => toast.success("Recovery phrase copied"))
                .catch(() => toast.error("Couldn't copy. Write the words down instead"))
            }
          >
            Copy
          </button>
          <button type="button" className={quietButtonClass} onClick={onCancel}>
            Cancel
          </button>
        </div>
      </div>
    );
  }

  function check(e: React.FormEvent) {
    e.preventDefault();
    if (asked.some((n, i) => answers[i].trim().toLowerCase() !== words[n])) {
      return setError("Those aren't the right words. Check what you saved");
    }
    setError(null);
    onConfirmed();
  }

  return (
    <form method="post" onSubmit={check} className="space-y-4">
      <p className="text-sm text-foreground">Enter two of the words, to be sure you have them.</p>
      <div className="flex flex-wrap gap-4">
        {asked.map((n, i) => (
          <div key={n} className="w-40 space-y-1.5">
            <Label htmlFor={`phrase-word-${i}`}>Word {n + 1}</Label>
            <Input
              id={`phrase-word-${i}`}
              value={answers[i]}
              onChange={(e) => setAnswers(answers.map((a, j) => (j === i ? e.target.value : a)))}
              autoComplete="off"
              autoCapitalize="none"
              spellCheck={false}
              aria-invalid={!!error}
              aria-describedby={error ? "phrase-error" : undefined}
            />
          </div>
        ))}
      </div>
      {error && (
        <p id="phrase-error" role="alert" className="text-xs text-destructive">
          {error}
        </p>
      )}
      <div className="flex gap-2">
        <button type="submit" className={primaryButtonClass} disabled={busy}>
          {busy ? "Working…" : purpose === "change" ? "Use this phrase" : "Turn on"}
        </button>
        <button type="button" className={quietButtonClass} onClick={() => setChecking(false)}>
          Show the words again
        </button>
      </div>
    </form>
  );
}

/** Asks for the phrase, on a new device or after it was changed on another. */
function EnterPhrase({ label, onDone }: { label: string; onDone: () => void }) {
  const [typed, setTyped] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const { cleanPhrase, isPhrase } = await import("@/lib/e2ee/recovery");
      if (!isPhrase(typed)) {
        setError("That isn't a recovery phrase. Check the 12 words and their order");
      } else if (await encryption("unlock", cleanPhrase(typed))) {
        setTyped("");
        onDone();
      } else setError("That phrase isn't this account's");
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <form method="post" onSubmit={submit} className="space-y-3">
      <div className="space-y-1.5">
        <Label htmlFor="recovery-phrase">Recovery phrase</Label>
        <Textarea
          id="recovery-phrase"
          value={typed}
          onChange={(e) => setTyped(e.target.value)}
          rows={2}
          autoComplete="off"
          autoCapitalize="none"
          spellCheck={false}
          className="resize-none font-mono"
          aria-invalid={!!error}
          aria-describedby={error ? "recovery-phrase-error" : undefined}
        />
        {error && (
          <p id="recovery-phrase-error" role="alert" className="text-xs text-destructive">
            {error}
          </p>
        )}
      </div>
      <button type="submit" className={primaryButtonClass} disabled={busy || !typed.trim()}>
        {busy ? "Opening your messages…" : label}
      </button>
    </form>
  );
}

const Facts = () => (
  <ul className="list-disc space-y-1.5 pl-5 text-sm text-foreground">
    <li>
      New chats and groups where everyone has this on are encrypted. Our server can&apos;t read
      their messages or photos.
    </li>
    <li>
      You get a recovery phrase of 12 words. You need it on every new device and after signing out.
    </li>
    <li>
      <strong className="font-medium">
        If you lose the phrase and your devices, your encrypted messages are gone.
      </strong>{" "}
      We can&apos;t get them back.
    </li>
    <li>
      Our server still sees who writes to whom, who is in which group, when, how large messages
      are, and reactions. Earlier messages aren&apos;t encrypted.
    </li>
  </ul>
);

/** Encrypted chats: turning them on, opening them on this device, and the recovery phrase. */
export function EncryptionSection({ hasPassword }: { hasPassword: boolean | undefined }) {
  const queryClient = useQueryClient();
  const status = useEncryptionStore((s) => s.status);
  const needsPhrase = useEncryptionStore((s) => s.needsPhrase);
  const [making, setMaking] = useState<{ purpose: Purpose; phrase: string } | null>(null);
  const [explaining, setExplaining] = useState(false);
  const [busy, setBusy] = useState(false);
  /** Waiting for "confirm it's you" */
  const [pending, setPending] = useState<{ action: string; run: () => Promise<void> } | null>(null);

  async function begin(purpose: Purpose) {
    if (
      purpose === "restart" &&
      !window.confirm(
        "Start over? You'll lose every encrypted message you have now, on all your devices, and the people you chat with are told your security number changed.",
      )
    ) {
      return;
    }
    setBusy(true);
    try {
      // Asked before the words are shown: nobody should write down a phrase that isn't used
      if (purpose !== "setup" && !(await encryption("isFresh"))) {
        setPending({
          action: purpose === "restart" ? "start over" : "change your recovery phrase",
          run: () => show(purpose),
        });
        return;
      }
      await show(purpose);
    } catch (error) {
      say(error);
    } finally {
      setBusy(false);
    }
  }

  async function show(purpose: Purpose) {
    const { newPhrase } = await import("@/lib/e2ee/recovery");
    setExplaining(false);
    setMaking({ purpose, phrase: newPhrase() });
  }

  async function finish() {
    if (!making) return;
    const { purpose, phrase } = making;
    setBusy(true);
    try {
      if (purpose === "change") await encryption("changePhrase", phrase);
      else await encryption("setup", phrase, purpose === "restart");
      useAuthStore.getState().updateUser({ e2ee: true });
      refetchLatest(queryClient, chatKeys.list);
      setMaking(null);
      toast.success(
        purpose === "change" ? "Your recovery phrase is changed" : "Encrypted chats are on",
      );
    } catch (error) {
      if (codeOf(error) === "reauth_required") {
        setPending({ action: "finish", run: finish });
      } else say(error);
    } finally {
      setBusy(false);
    }
  }

  const startOver = (
    <button
      type="button"
      className={quietButtonClass}
      disabled={busy}
      onClick={() => void begin("restart")}
    >
      Start over
    </button>
  );

  const body = making ? (
    <NewPhrase
      key={making.phrase}
      {...making}
      busy={busy}
      onConfirmed={() => void finish()}
      onCancel={() => setMaking(null)}
    />
  ) : status === "starting" ? (
    <p className="text-sm text-muted-foreground">Checking…</p>
  ) : status === "unsupported" ? (
    <p className="text-sm text-foreground">
      This browser can&apos;t do it. Encryption needs a current browser and a secure (https) address.
    </p>
  ) : status === "error" ? (
    <div className="flex flex-wrap items-center gap-3">
      <p className="text-sm text-foreground">Encrypted chats couldn&apos;t start.</p>
      <Button size="sm" variant="outline" onClick={pokeEncryption}>
        Try again
      </Button>
    </div>
  ) : status === "off" ? (
    explaining ? (
      <div className="space-y-4">
        <Facts />
        <div className="flex gap-2">
          <button
            type="button"
            className={primaryButtonClass}
            disabled={busy}
            onClick={() => void begin("setup")}
          >
            Show my recovery phrase
          </button>
          <button type="button" className={quietButtonClass} onClick={() => setExplaining(false)}>
            Not now
          </button>
        </div>
      </div>
    ) : (
      <button type="button" className={primaryButtonClass} onClick={() => setExplaining(true)}>
        Set up encrypted chats
      </button>
    )
  ) : status === "locked" ? (
    <div className="space-y-5">
      <p className="text-sm text-foreground">
        Encrypted chats are on for your account. Enter your recovery phrase to use them on this
        device.
      </p>
      <EnterPhrase label="Unlock" onDone={() => toast.success("Encrypted chats are unlocked")} />
      <div className="space-y-1 border-t border-border pt-4">
        <p className="text-sm text-muted-foreground">
          Lost your phrase? If another device still opens your chats, make a new one there. Otherwise
          you can start over, without your encrypted messages.
        </p>
        <div className="-ml-3">{startOver}</div>
      </div>
    </div>
  ) : needsPhrase ? (
    <div className="space-y-4">
      <p className="text-sm text-foreground">
        Your recovery phrase was changed on another device. Enter the new one to keep backing up
        messages from this device.
      </p>
      <EnterPhrase label="Continue" onDone={() => toast.success("This device is backed up again")} />
    </div>
  ) : (
    <div className="space-y-3">
      <p className="text-sm text-foreground">
        On.{" "}
        <span className="text-muted-foreground">
          This device can read your encrypted chats. Keep your recovery phrase safe: signing out
          removes the keys from this device.
        </span>
      </p>
      <div className="-ml-3 flex flex-wrap gap-2">
        <button
          type="button"
          className={quietButtonClass}
          disabled={busy}
          onClick={() => void begin("change")}
        >
          New recovery phrase
        </button>
        {startOver}
      </div>
    </div>
  );

  return (
    <SettingsSection
      id="encryption"
      title="Encrypted chats"
      description="Chats between two people that only their own devices can read."
    >
      {body}
      <ConfirmItsYouDialog
        open={!!pending}
        onOpenChange={(open) => !open && setPending(null)}
        hasPassword={hasPassword}
        action={pending?.action ?? ""}
        onConfirmed={() => {
          const next = pending;
          setPending(null);
          void next?.run().catch(say);
        }}
      />
    </SettingsSection>
  );
}
