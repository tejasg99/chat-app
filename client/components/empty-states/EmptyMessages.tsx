interface EmptyMessagesProps {
  chatName: string;
}

export function EmptyMessages({ chatName }: EmptyMessagesProps) {
  return (
    <div className="flex flex-1 flex-col items-center justify-center gap-2 px-6 text-center">
      <p className="text-sm font-medium text-foreground">No messages with {chatName} yet</p>
      <p className="text-sm text-muted-foreground">
        Press{" "}
        <kbd className="rounded-sm border border-border bg-card px-1.5 py-0.5 font-sans text-xs text-subtle">
          Enter
        </kbd>{" "}
        to send,{" "}
        <kbd className="rounded-sm border border-border bg-card px-1.5 py-0.5 font-sans text-xs text-subtle">
          Shift
        </kbd>{" "}
        +{" "}
        <kbd className="rounded-sm border border-border bg-card px-1.5 py-0.5 font-sans text-xs text-subtle">
          Enter
        </kbd>{" "}
        for a new line. Paste or drop a photo to share it.
      </p>
    </div>
  );
}
