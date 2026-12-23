"use client";

import { useState } from "react";
import { ShieldAlert } from "lucide-react";
import { toast } from "sonner";
import { encryption } from "@/lib/encryption";
import { failureMessage } from "@/lib/errors";
import { acceptMemberList, confirmMembers, finishGroup } from "@/lib/groups";
import { listNames } from "@/lib/systemMessage";
import { useAuthStore } from "@/stores/authStore";
import { useGroupStore } from "@/stores/groupStore";
import { Button } from "@/components/ui/button";
import type { IChat } from "@/types";
import { useDetailsPanel } from "./DetailsPanel";

interface Notice {
  text: string;
  /** Why, or what to do about it */
  more?: string;
  action?: { label: string; confirm?: string; run: () => Promise<unknown> };
}

/** Above the composer of an encrypted group while something about its members needs a look. */
export function GroupBar({ chat }: { chat: IChat }) {
  const view = useGroupStore((s) => s.views[chat._id]);
  const me = useAuthStore((s) => s.user?._id) ?? "";
  const details = useDetailsPanel();
  const [busy, setBusy] = useState(false);

  const nameOf = (id: string) => chat.members.find((m) => m._id === id)?.name ?? "Someone";
  const names = (ids: string[]) => listNames(ids.map(nameOf));

  function notice(): Notice | null {
    if (!view) return null;
    if (view.status === "missing") {
      const others = [...chat.members, ...(chat.invited ?? [])].filter((p) => p._id !== me);
      return view.canSign
        ? {
            text: "This group isn't ready yet. Nobody can write until you finish setting it up.",
            action: {
              label: "Finish",
              confirm: `Is everyone here who should be, and nobody else? ${listNames(others.map((p) => p.name))}`,
              run: () => finishGroup(chat._id, others.map((p) => p._id)),
            },
          }
        : { text: "This group isn't ready yet. An admin has to open it first." };
    }
    if (view.status === "unconfirmed") {
      return {
        text: "The member list changed in a way this device can't check. Nothing is sent until you've looked at who is here.",
        more: view.signer
          ? `It was signed by ${nameOf(view.signer)}. That happens when the last admin is gone and someone takes over.`
          : undefined,
        action: {
          label: "Looks right",
          confirm: `Go on with this member list? ${names(chat.members.map((m) => m._id))}`,
          run: () => acceptMemberList(chat),
        },
      };
    }
    if (view.blocked.length > 0) {
      return {
        text: `${names(view.blocked)}'s security number changed since you verified it. Nothing is sent until you check it.`,
        more: "They may have started over, or someone could be posing as them. Ask them another way.",
        action: {
          label: "Send anyway",
          run: () => Promise.all(view.blocked.map((id) => encryption("acceptPeer", id))),
        },
      };
    }
    if (view.unconfirmed.length === 0) return null;

    const ids = view.unconfirmed.map((u) => u.id);
    if (ids.includes(me) && !view.canSign) {
      return {
        text: "You can't read new messages here until an admin confirms you.",
        more: "That's because your keys changed, or you were added in a way the others can't check.",
      };
    }
    const others = ids.filter((id) => id !== me);
    if (others.length === 0) return null;
    const startedOver = view.unconfirmed.every((u) => u.reason === "changed");
    const them = others.length === 1 ? "them" : "each of them";
    return {
      text: `${names(others)} can't read new messages until ${view.canSign ? "you confirm" : "an admin confirms"} ${them}.`,
      more: startedOver
        ? "Their security number changed. They may have started over, or someone could be posing as them."
        : "No admin's device added them.",
      ...(view.canSign && {
        action: {
          label: "Confirm",
          confirm: `Did you check that this is really ${names(others)}? They'll be able to read new messages.`,
          run: () => confirmMembers(chat._id, others),
        },
      }),
    };
  }

  const shown = notice();
  if (!shown) return null;
  const { text, more, action } = shown;

  async function act() {
    if (!action || (action.confirm && !window.confirm(action.confirm))) return;
    setBusy(true);
    try {
      await action.run();
    } catch (error) {
      toast.error(failureMessage(error, "That didn't work. Try again"));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div role="alert" className="shrink-0 px-4 pt-1 pb-2">
      <div className="mx-auto flex max-w-3xl flex-wrap items-center gap-3 rounded-2xl border border-destructive/40 bg-card px-4 py-3">
        <ShieldAlert aria-hidden="true" className="size-4 shrink-0 stroke-[1.5] text-destructive" />
        <p className="min-w-0 flex-1 basis-56 text-sm text-foreground">
          {text} {more && <span className="text-muted-foreground">{more}</span>}
        </p>
        <Button size="sm" variant="ghost" onClick={() => details.setOpen(true)}>
          See members
        </Button>
        {action && (
          <Button size="sm" disabled={busy} onClick={() => void act()}>
            {action.label}
          </Button>
        )}
      </div>
    </div>
  );
}
