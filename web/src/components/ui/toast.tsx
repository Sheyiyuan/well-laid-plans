import * as React from "react";
import { AlertCircle, Check, X } from "lucide-react";
import { useI18n } from "@/lib/i18n";

export type ToastVariant = "error" | "success";

interface ToastItem {
  id: number;
  message: string;
  variant: ToastVariant;
}

interface ToastApi {
  show: (message: string, variant?: ToastVariant) => void;
  error: (message: string) => void;
  success: (message: string) => void;
}

const TOAST_DURATION_MS = 3500;
const MAX_VISIBLE_TOASTS = 3;

const ToastContext = React.createContext<ToastApi | null>(null);

export function ToastProvider({ children }: { children: React.ReactNode }) {
  const { t } = useI18n();
  const [items, setItems] = React.useState<ToastItem[]>([]);
  const nextIdRef = React.useRef(1);
  const timersRef = React.useRef<Map<number, number>>(new Map());

  const dismiss = React.useCallback((id: number) => {
    const timer = timersRef.current.get(id);
    if (timer !== undefined) {
      window.clearTimeout(timer);
      timersRef.current.delete(id);
    }
    setItems((prev) => prev.filter((item) => item.id !== id));
  }, []);

  const show = React.useCallback(
    (message: string, variant: ToastVariant = "error") => {
      const trimmed = message.trim();
      if (!trimmed) return;
      const id = nextIdRef.current++;

      setItems((prev) => {
        const next = [...prev, { id, message: trimmed, variant }];
        if (next.length > MAX_VISIBLE_TOASTS) {
          const evicted = next.slice(0, next.length - MAX_VISIBLE_TOASTS);
          for (const item of evicted) {
            const timer = timersRef.current.get(item.id);
            if (timer !== undefined) {
              window.clearTimeout(timer);
              timersRef.current.delete(item.id);
            }
          }
          return next.slice(next.length - MAX_VISIBLE_TOASTS);
        }
        return next;
      });

      const timer = window.setTimeout(() => {
        timersRef.current.delete(id);
        setItems((prev) => prev.filter((item) => item.id !== id));
      }, TOAST_DURATION_MS);
      timersRef.current.set(id, timer);
    },
    []
  );

  React.useEffect(() => {
    const timers = timersRef.current;
    return () => {
      for (const timer of timers.values()) {
        window.clearTimeout(timer);
      }
      timers.clear();
    };
  }, []);

  const api = React.useMemo<ToastApi>(
    () => ({
      show,
      error: (message: string) => show(message, "error"),
      success: (message: string) => show(message, "success"),
    }),
    [show]
  );

  return (
    <ToastContext.Provider value={api}>
      {children}
      {items.length > 0 && (
        <div
          aria-live="polite"
          aria-atomic="false"
          className="pointer-events-none fixed bottom-5 left-1/2 z-[100] flex -translate-x-1/2 flex-col items-center gap-2 px-4"
        >
          {items.map((item) => (
            <div
              key={item.id}
              role={item.variant === "error" ? "alert" : "status"}
              className="pointer-events-auto flex max-w-[min(420px,calc(100vw-2rem))] items-center gap-2 rounded-lg border border-line-strong bg-surface-elevated px-3.5 py-2 text-[12.5px] font-medium text-fg shadow-[var(--wlp-shadow-sm)] animate-[slate-pop-in_150ms_cubic-bezier(0.16,1,0.3,1)]"
            >
              {item.variant === "error" ? (
                <AlertCircle className="h-3.5 w-3.5 shrink-0 text-danger" />
              ) : (
                <Check className="h-3.5 w-3.5 shrink-0 text-success" />
              )}
              <span className="min-w-0 break-words leading-snug">
                {item.message}
              </span>
              <button
                type="button"
                onClick={() => dismiss(item.id)}
                aria-label={t("common.dismissNotification")}
                className="ml-1 inline-flex h-4 w-4 shrink-0 items-center justify-center rounded text-fg-subtle transition-colors hover:text-fg cursor-pointer"
              >
                <X className="h-3 w-3" />
              </button>
            </div>
          ))}
        </div>
      )}
    </ToastContext.Provider>
  );
}

export function useToast(): ToastApi {
  const ctx = React.useContext(ToastContext);
  if (!ctx) {
    throw new Error("useToast must be used within ToastProvider");
  }
  return ctx;
}
