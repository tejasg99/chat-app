"use client";

import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { z } from "@/lib/zod";
import { toast } from "sonner";
import { Loader2 } from "lucide-react";

import api from "@/lib/axios";
import { chatKeys, flattenPages, type MessagePages } from "@/lib/chatCache";
import { revealFor } from "@/lib/encryption";
import { queryClient } from "@/lib/queryClient";
import { ApiResponse, IMessage, IReport, ReportReason, ReportTargetType } from "@/types";

import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import {
  Form,
  FormControl,
  FormField,
  FormItem,
  FormLabel,
  FormMessage,
} from "@/components/ui/form";

// ─── Schema ───────────────────────────────────────────────────────────────────
const reportSchema = z.object({
  reason: z.enum(
    ["spam", "harassment", "hate_speech", "inappropriate_content", "other"],
    { error: "Choose a reason" },
  ),
  description: z
    .string()
    .max(500, "Keep it under 500 characters")
    .optional(),
});

type ReportFormData = z.infer<typeof reportSchema>;

// ─── Reason labels ────────────────────────────────────────────────────────────
const REASON_OPTIONS: {
  value: ReportReason;
  label: string;
  description: string;
}[] = [
  {
    value: "spam",
    label: "Spam",
    description: "Unsolicited or repetitive content",
  },
  {
    value: "harassment",
    label: "Harassment",
    description: "Targeted abuse or bullying",
  },
  {
    value: "hate_speech",
    label: "Hate speech",
    description: "Discriminatory or hateful language",
  },
  {
    value: "inappropriate_content",
    label: "Inappropriate content",
    description: "Offensive or explicit material",
  },
  {
    value: "other",
    label: "Other",
    description: "Something not listed here",
  },
];

interface ReportModalProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  targetType: ReportTargetType;
  targetId: string;
  /** Display name of what is being reported — shown in the header */
  targetLabel?: string;
  /** The reported message, so that an encrypted one can be shown to the moderators */
  message?: IMessage;
}

/** Moderators see the message and up to this many before it (server: CONTEXT) */
const CONTEXT = 5;

/** The reported encrypted message and the ones just before it */
function toReveal(message: IMessage): IMessage[] {
  const loaded = flattenPages(
    queryClient.getQueryData<MessagePages>(chatKeys.messages(message.chat)),
  );
  const at = loaded.findIndex((m) => m._id === message._id);
  return at < 0 ? [message] : loaded.slice(Math.max(0, at - CONTEXT), at + 1);
}

export function ReportModal({
  open,
  onOpenChange,
  targetType,
  targetId,
  targetLabel,
  message,
}: ReportModalProps) {
  const form = useForm<ReportFormData>({
    resolver: zodResolver(reportSchema),
    defaultValues: { reason: undefined, description: "" },
  });

  const {
    watch,
    formState: { isSubmitting },
  } = form;
  const selectedReason = watch("reason");
  const description = watch("description") ?? "";

  async function onSubmit(values: ReportFormData) {
    try {
      const reveal = message?.encrypted ? await revealFor(toReveal(message)) : [];
      const { data } = await api.post<ApiResponse<IReport>>("/reports", {
        targetType,
        targetId,
        reason: values.reason,
        ...(values.description?.trim()
          ? { description: values.description.trim() }
          : {}),
        ...(reveal.length > 0 && { reveal }),
      });
      if (!data.data) throw new Error(data.message);

      // The dialog closes, so say it went through
      toast("Report sent. A moderator will review it");
      form.reset();
      onOpenChange(false);
    } catch (err: unknown) {
      const message =
        (err as { response?: { data?: { message?: string } } })?.response?.data
          ?.message ?? "Couldn't send the report. Try again";
      toast.error(message);
    }
  }

  function handleClose() {
    form.reset();
    onOpenChange(false);
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(val) => {
        if (!val) handleClose();
        else onOpenChange(true);
      }}
    >
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Report {targetType === "user" ? "person" : "message"}</DialogTitle>
          {targetLabel && <DialogDescription>{targetLabel}</DialogDescription>}
        </DialogHeader>

        <Form {...form}>
          <form method="post" onSubmit={form.handleSubmit(onSubmit)} className="space-y-4">
            <FormField
              control={form.control}
              name="reason"
              render={({ field }) => (
                <FormItem>
                  <FormLabel className="mb-2">What&apos;s wrong?</FormLabel>
                  <FormControl>
                    <div role="radiogroup" className="-mx-2 space-y-0.5">
                      {REASON_OPTIONS.map((option) => {
                        const isSelected = field.value === option.value;
                        return (
                          <button
                            key={option.value}
                            type="button"
                            role="radio"
                            aria-checked={isSelected}
                            onClick={() => field.onChange(option.value)}
                            className="flex w-full items-start gap-3 rounded-lg px-2 py-2 text-left transition-colors outline-none hover:bg-raised focus-visible:ring-2 focus-visible:ring-ring aria-checked:bg-raised"
                          >
                            <span
                              aria-hidden="true"
                              className={`mt-0.5 flex size-4 shrink-0 items-center justify-center rounded-full border transition-colors ${
                                isSelected ? "border-primary" : "border-input"
                              }`}
                            >
                              {isSelected && <span className="size-2 rounded-full bg-primary" />}
                            </span>
                            <span className="min-w-0 flex-1">
                              <span className="block text-sm text-foreground">{option.label}</span>
                              <span className="block text-xs text-muted-foreground">
                                {option.description}
                              </span>
                            </span>
                          </button>
                        );
                      })}
                    </div>
                  </FormControl>
                  <FormMessage className="text-xs text-destructive" />
                </FormItem>
              )}
            />

            <FormField
              control={form.control}
              name="description"
              render={({ field }) => (
                <FormItem className="space-y-1.5">
                  <FormLabel>
                    Details <span className="font-normal text-muted-foreground">(optional)</span>
                  </FormLabel>
                  <FormControl>
                    <Textarea rows={3} className="resize-none" {...field} />
                  </FormControl>
                  <div className="flex items-center justify-between">
                    <FormMessage className="text-xs text-destructive" />
                    <span
                      className={`ml-auto text-xs tabular-nums ${
                        description.length > 450 ? "text-destructive" : "text-muted-foreground"
                      }`}
                    >
                      {description.length}/500
                    </span>
                  </div>
                </FormItem>
              )}
            />

            {message?.encrypted && (
              <p className="text-sm text-muted-foreground">
                This message is encrypted. Reporting it shows our moderators what it says, and up to{" "}
                {CONTEXT} messages before it.
              </p>
            )}

            <DialogFooter>
              <Button type="button" variant="ghost" onClick={handleClose}>
                Cancel
              </Button>
              <Button type="submit" variant="destructive" disabled={isSubmitting || !selectedReason}>
                {isSubmitting && <Loader2 className="animate-spin" />}
                {isSubmitting ? "Sending…" : "Send report"}
              </Button>
            </DialogFooter>
          </form>
        </Form>
      </DialogContent>
    </Dialog>
  );
}
