"use client";

import { useState, useRef, useCallback, useEffect } from "react";
import { Send, ImageIcon, Smile, Pencil, X, Check } from "lucide-react";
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
      toast.error("A message can't be empty. Delete it instead.");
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
      toast.error((error as Error).message || "Couldn't save your edit.");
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

  return (
    <div className="shrink-0 px-4 pb-4 pt-2">
      {editing ? (
        <div className="mb-2 flex items-center gap-2 rounded-xl bg-surface-container px-3 py-2">
          <Pencil className="w-3.5 h-3.5 shrink-0 text-brand-primary" />
          <div className="min-w-0 flex-1">
            <p className="text-xs font-medium text-brand-primary">
              Editing message
            </p>
            <p className="truncate text-xs text-muted-foreground">
              {editing.content}
            </p>
          </div>
          <button
            type="button"
            onClick={onCancelEdit}
            className="w-6 h-6 rounded-full flex items-center justify-center text-muted-foreground hover:text-foreground hover:bg-surface-container-high transition-smooth"
            aria-label="Cancel editing"
          >
            <X className="w-3.5 h-3.5" />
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

      <div className="flex items-end gap-1 bg-surface-container rounded-2xl px-2 py-2">
        {!editing && (
          <>
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              className="w-8 h-8 rounded-full shrink-0 mb-0.5 flex items-center justify-center text-muted-foreground hover:text-foreground hover:bg-surface-container-high transition-smooth"
              aria-label="Send an image"
            >
              <ImageIcon className="w-4 h-4" />
            </button>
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
            <button
              type="button"
              className="w-8 h-8 rounded-full shrink-0 mb-0.5 flex items-center justify-center text-muted-foreground hover:text-foreground hover:bg-surface-container-high transition-smooth"
              aria-label="Insert emoji"
            >
              <Smile className="w-4 h-4" />
            </button>
          }
        />

        <Textarea
          ref={textareaRef}
          value={content}
          onChange={handleChange}
          onKeyDown={handleKeyDown}
          onPaste={handlePaste}
          placeholder={editing ? "Edit your message" : "Type a message"}
          aria-label={editing ? "Edit message" : "Message"}
          rows={1}
          className="flex-1 resize-none border-0 bg-transparent px-1 text-sm text-foreground placeholder:text-muted-foreground focus-visible:ring-0 focus-visible:ring-offset-0 min-h-8 max-h-40 leading-relaxed py-1.5"
        />

        <Button
          type="button"
          size="icon"
          onClick={sendMessage}
          disabled={!content.trim() || saving}
          className="w-8 h-8 rounded-full shrink-0 mb-0.5 bg-brand-primary hover:bg-brand-secondary-container text-on-primary transition-smooth disabled:opacity-40"
          aria-label={editing ? "Save edit" : "Send message"}
        >
          {editing ? (
            <Check className="w-3.5 h-3.5" />
          ) : (
            <Send className="w-3.5 h-3.5" />
          )}
        </Button>
      </div>

      <p className="text-xs text-muted-foreground text-center mt-1.5">
        {editing
          ? "Enter to save · Esc to cancel"
          : "Enter to send · Shift+Enter for a new line · Paste or drop images"}
      </p>
    </div>
  );
}
