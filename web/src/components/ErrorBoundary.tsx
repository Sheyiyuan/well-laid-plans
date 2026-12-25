import * as React from "react";
import { BrandLogo } from "@/components/BrandLogo";
import { Button } from "@/components/ui/button";
import { getLocale, translate } from "@/lib/i18n";

interface ErrorBoundaryProps {
  children: React.ReactNode;
}

interface ErrorBoundaryState {
  hasError: boolean;
}

export class ErrorBoundary extends React.Component<
  ErrorBoundaryProps,
  ErrorBoundaryState
> {
  constructor(props: ErrorBoundaryProps) {
    super(props);
    this.state = { hasError: false };
  }

  static getDerivedStateFromError(): ErrorBoundaryState {
    return { hasError: true };
  }

  componentDidCatch(error: Error, info: React.ErrorInfo) {
    console.error("[well-laid-plans] render error:", error, info);
  }

  render() {
    if (!this.state.hasError) {
      return this.props.children;
    }

    const locale = getLocale();
    return (
      <div className="flex min-h-screen items-center justify-center bg-surface px-4 text-fg">
        <div className="w-full max-w-[360px] rounded-xl border border-line-strong bg-surface-elevated p-6 text-center shadow-[var(--wlp-shadow-sm)]">
          <div className="mx-auto flex h-9 w-9 items-center justify-center">
            <BrandLogo className="h-7 w-7" />
          </div>
          <h1 className="mt-3 text-[15px] font-semibold tracking-tight text-fg">
            {translate(locale, "errorBoundary.title")}
          </h1>
          <p className="mt-1.5 text-[12.5px] leading-relaxed text-fg-muted">
            {translate(locale, "errorBoundary.description")}
          </p>
          <div className="mt-5">
            <Button
              type="button"
              onClick={() => window.location.reload()}
              className="h-8.5 px-4 text-[12.5px]"
            >
              {translate(locale, "errorBoundary.reload")}
            </Button>
          </div>
        </div>
      </div>
    );
  }
}
