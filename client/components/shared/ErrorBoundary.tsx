"use client";

import React from "react";
import { AlertTriangle, RefreshCw } from "lucide-react";
import { Button } from "@/components/ui/button";

interface ErrorBoundaryProps {
  children: React.ReactNode;
  fallback?: React.ReactNode;
}

interface ErrorBoundaryState {
  hasError: boolean;
  error: Error | null;
}

export class ErrorBoundary extends React.Component<
  ErrorBoundaryProps,
  ErrorBoundaryState
> {
  constructor(props: ErrorBoundaryProps) {
    super(props);
    this.state = { hasError: false, error: null };
  }

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return { hasError: true, error };
  }

  componentDidCatch(error: Error, info: React.ErrorInfo) {
    // In production you'd send this to an error reporting service
    console.error("[ErrorBoundary]", error, info.componentStack);
  }

  handleReset = () => {
    this.setState({ hasError: false, error: null });
  };

  render() {
    if (this.state.hasError) {
      if (this.props.fallback) return this.props.fallback;

      return (
        <div role="alert" className="flex h-full w-full flex-col items-center justify-center gap-2 p-8 text-center">
          <AlertTriangle aria-hidden="true" className="size-5 stroke-[1.5] text-destructive" />
          <h2 className="text-base font-semibold text-foreground">This part didn&apos;t load</h2>
          <p className="max-w-xs text-sm text-muted-foreground">
            Try it again. If it keeps happening, reload the page.
          </p>
          <div className="mt-4 flex gap-2">
            <Button size="sm" variant="secondary" onClick={this.handleReset}>
              <RefreshCw />
              Try again
            </Button>
            <Button size="sm" variant="ghost" onClick={() => window.location.reload()}>
              Reload page
            </Button>
          </div>
          {/* Dev-only error details */}
          {process.env.NODE_ENV === "development" && this.state.error && (
            <pre className="mt-6 w-full max-w-sm overflow-auto rounded-xl bg-destructive/5 p-4 text-left text-xs text-destructive">
              {this.state.error.message}
            </pre>
          )}
        </div>
      );
    }

    return this.props.children;
  }
}
