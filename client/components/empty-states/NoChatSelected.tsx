export function NoChatSelected() {
  return (
    <div className="bg-doodle flex h-full w-full flex-col items-center justify-center gap-1 bg-background px-6 text-center">
      <p className="text-sm font-medium text-foreground">Pick a chat to read it here</p>
      <p className="text-sm text-muted-foreground">Or start a new one from the list</p>
    </div>
  );
}
