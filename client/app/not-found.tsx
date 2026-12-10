import Link from "next/link";
import { ArrowLeft } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Wordmark } from "@/components/brand/Wordmark";

export default function NotFound() {
  return (
    <div className="bg-doodle flex min-h-screen flex-col items-center justify-center gap-6 bg-background px-6 text-center">
      <Wordmark />
      <div>
        <h1 className="font-heading text-2xl font-semibold text-foreground">There&apos;s nothing at this address</h1>
        <p className="mt-2 text-sm text-subtle">The link may be old, or the chat may have been deleted.</p>
      </div>
      <Button variant="secondary" asChild>
        <Link href="/chats">
          <ArrowLeft />
          Back to chats
        </Link>
      </Button>
    </div>
  );
}
