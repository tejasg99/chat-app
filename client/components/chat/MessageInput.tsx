"use client";

import { useState, useRef, useCallback, useEffect } from "react";
import { ArrowUp, ImageIcon, Smile, Pencil, X, Check } from "lucide-react";
import { toast } from "sonner";

import { IMessage } from "@/types";
import {
  editMessage,
  imageFileError,
  sendImage,
  sendText,
} from "@/lib/messaging";
import { useTyping } from "@/hooks/useTyping";
import { useDraftStore } from "@/stores/draftStore";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { ReplyPreview } from "./ReplyPreview";
import { ReactionPicker } from "./ReactionPicker";
import { BlockedComposer, type BlockState } from "./BlockedComposer";

interface MessageInputProps {
  chatId: string;
  replyTo: IMessage | null;
  onClearReply: () => void;
  /** Your message being edited, or null */
  editing: IMessage | null;
  onCancelEdit: () => void;
  /** Direct chats where sending isn't allowed */
  blocked: BlockState | null;
}

const MAX_HEIGHT = 160;

/** Sends a picked or pasted image (after checking it). */
export function queueImage(
  chatId: string,
  file: File,
  replyTo: IMessage | null,
): boolean {
  const error = imageFileError(file);
  if (error) {
    toast.error(error);
    return false;
  }
  void sendImage(chatId, file, replyTo);
  return true;
}

export function MessageInput({
  chatId,
  replyTo,
  onClearReply,
  editing,
  onCancelEdit,
  blocked,
}: MessageInputProps) {
  // Starts from this chat's saved draft (the input is keyed per chat)
  const [content, setContent] = useState(
    () => useDraftStore.getState().drafts[chatId] ?? "",
  );
  const [saving, setSaving] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const { onTypingInput, stopTyping } = useTyping(chatId);
  const setDraft = useDraftStore((s) => s.setDraft);
  const clearDraft = useDraftStore((s) => s.clearDraft);

  const resize = useCallback(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, MAX_HEIGHT)}px`;
  }, []);

  // Entering edit mode puts the message's text in the box; leaving it brings
  // the draft back
  const editingId = editing?._id ?? null;
  const [prevEditingId, setPrevEditingId] = useState<string | null>(null);
  if (editingId !== prevEditingId) {
    setPrevEditingId(editingId);
    setContent(
      editing
        ? editing.content
        : (useDraftStore.getState().drafts[chatId] ?? ""),
    );
  }
  useEffect(() => {
    resize();
    if (editingId) {
      const el = textareaRef.current;
      el?.focus();
      el?.setSelectionRange(el.value.length, el.value.length);
    }
  }, [editingId, resize]);

  // Focus the box when you pick a message to reply to
  useEffect(() => {
    if (replyTo) textareaRef.current?.focus();
  }, [replyTo]);

  const finishEdit = useCallback(async () => {
    if (!editing) return;
    const trimmed = content.trim();
    if (!trimmed) {
      toast.error("A message can't be empty. Delete it instead");
      return;
    }
    if (trimmed === editing.content) {
      onCancelEdit();
      return;
    }
    setSaving(true);
    try {
      await editMessage(editing._id, trimmed);
      onCancelEdit();
    } catch (error) {
      toast.error((error as Error).message || "Couldn't save your edit. Try again");
    } finally {
      setSaving(false);
    }
  }, [content, editing, onCancelEdit]);

  const sendMessage = useCallback(() => {
    if (editing) {
      void finishEdit();
      return;
    }
    const trimmed = content.trim();
    if (!trimmed) return;

    // Shows at once as "sending"; lib/messaging handles the ack and retries
    sendText(chatId, trimmed, replyTo);

    setContent("");
    clearDraft(chatId);
    onClearReply();
    stopTyping();
    requestAnimationFrame(resize);
  }, [
    editing,
    finishEdit,
    content,
    chatId,
    replyTo,
    clearDraft,
    onClearReply,
    stopTyping,
    resize,
  ]);

  function handleKeyDown(e: React.KeyboardEvent<HTMLTextAreaElement>) {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      sendMessage();
    } else if (e.key === "Escape") {
      if (editing) onCancelEdit();
      else if (replyTo) onClearReply();
    }
  }

  function updateContent(value: string) {
    setContent(value);
    if (!editing) {
      setDraft(chatId, value);
      onTypingInput();
    }
  }

  function handleChange(e: React.ChangeEvent<HTMLTextAreaElement>) {
    updateContent(e.target.value);
    resize();
  }

  // ── Emoji: inserted at the cursor ─────────────────────────────────────────
  function insertEmoji(emoji: string) {
    const el = textareaRef.current;
    const start = el?.selectionStart ?? content.length;
    const end = el?.selectionEnd ?? content.length;
    const next = content.slice(0, start) + emoji + content.slice(end);
    updateContent(next);
    requestAnimationFrame(() => {
      el?.focus();
      const caret = start + emoji.length;
      el?.setSelectionRange(caret, caret);
      resize();
    });
  }

  // ── Images: picked, or pasted from the clipboard ──────────────────────────
  function handleImagePick(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    // Clear the input so picking the same file again still fires onChange
    e.target.value = "";
    if (file && queueImage(chatId, file, replyTo)) onClearReply();
  }

  function handlePaste(e: React.ClipboardEvent<HTMLTextAreaElement>) {
    if (editing) return;
    const image = [...e.clipboardData.files].find((f) =>
      f.type.startsWith("image/"),
    );
    if (!image) return;
    e.preventDefault();
    if (queueImage(chatId, image, replyTo)) onClearReply();
  }

  if (blocked) return <BlockedComposer state={blocked} />;

  const canSend = !!content.trim() && !saving;

  return (
    <div className="shrink-0 px-4 pt-1 pb-4">
      <div className="mx-auto max-w-3xl">
        {editing ? (
          <div className="mb-2 flex items-center gap-3 rounded-lg border-l-2 border-input bg-raised py-1.5 pr-1.5 pl-3">
            <Pencil aria-hidden="true" className="size-4 shrink-0 stroke-[1.5] text-muted-foreground" />
            <div className="min-w-0 flex-1">
              <p className="text-xs font-medium text-subtle">Editing message</p>
              <p className="truncate text-sm text-muted-foreground">{editing.content}</p>
            </div>
            <span className="hidden text-xs text-muted-foreground sm:inline">Esc to cancel</span>
            <button
              type="button"
              onClick={onCancelEdit}
              className="flex size-8 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors outline-none hover:bg-raised-strong hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring pointer-coarse:size-11"
              aria-label="Cancel editing"
            >
              <X className="size-4 stroke-[1.5]" />
            </button>
          </div>
        ) : (
          replyTo && (
            <div className="mb-2">
              <ReplyPreview
                senderName={replyTo.sender.name}
                content={replyTo.content}
                messageType={replyTo.type}
                isDeleted={replyTo.isDeleted}
                onClose={onClearReply}
              />
            </div>
          )
        )}

        <div className="flex items-end gap-1 rounded-2xl border border-input bg-card p-1.5 transition-[border-color,box-shadow] focus-within:border-ring focus-within:ring-2 focus-within:ring-ring/25">
          {!editing && (
            <>
              <Button
                type="button"
                variant="ghost"
                size="icon"
                onClick={() => fileInputRef.current?.click()}
                aria-label="Send a photo"
              >
                <ImageIcon />
              </Button>
              <input
                ref={fileInputRef}
                type="file"
                accept="image/*"
                className="hidden"
                onChange={handleImagePick}
                data-testid="image-input"
              />
            </>
          )}

          <ReactionPicker
            onReact={insertEmoji}
            side="top"
            align="start"
            trigger={
              <Button type="button" variant="ghost" size="icon" aria-label="Insert emoji">
                <Smile />
              </Button>
            }
          />

          <Textarea
            ref={textareaRef}
            value={content}
            onChange={handleChange}
            onKeyDown={handleKeyDown}
            onPaste={handlePaste}
            placeholder="Message"
            aria-label={editing ? "Edit message" : "Message"}
            rows={1}
            className="max-h-40 min-h-9 flex-1 resize-none rounded-none border-0 bg-transparent px-1 py-1.5 text-body shadow-none focus-visible:ring-0 pointer-coarse:min-h-11 md:text-body"
          />

          <Button
            type="button"
            size="icon"
            onClick={sendMessage}
            disabled={!canSend}
            className="rounded-xl disabled:bg-raised disabled:text-muted-foreground disabled:opacity-100"
            aria-label={editing ? "Save edit" : "Send message"}
          >
            {editing ? <Check /> : <ArrowUp />}
          </Button>
        </div>
      </div>
    </div>
  );
}
