import * as React from "react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { useI18n } from "@/lib/i18n";

export interface ConfirmOptions {
  title: string;
  detail?: string;
  confirmText?: string;
  cancelText?: string;
}

interface ConfirmDialogProps extends ConfirmOptions {
  open: boolean;
  busy?: boolean;
  onCancel: () => void;
  onConfirm: () => void;
}

export function ConfirmDialog({
  open,
  title,
  detail,
  confirmText,
  cancelText,
  busy = false,
  onCancel,
  onConfirm,
}: ConfirmDialogProps) {
  const { t } = useI18n();
  const resolvedConfirm = confirmText ?? t("common.delete");
  const resolvedCancel = cancelText ?? t("common.cancel");
  return (
    <Dialog open={open} onOpenChange={(next) => !next && !busy && onCancel()}>
      <DialogContent hideClose className="max-w-[380px] gap-4 p-5">
        <DialogHeader className="gap-1.5">
          <DialogTitle className="text-[15px] font-semibold text-fg">
            {title}
          </DialogTitle>
          {detail ? (
            <DialogDescription className="text-[12.5px] leading-relaxed text-fg-muted">
              {detail}
            </DialogDescription>
          ) : (
            <DialogDescription className="sr-only">{title}</DialogDescription>
          )}
        </DialogHeader>

        <DialogFooter className="pt-0">
          <Button
            type="button"
            variant="outline"
            autoFocus
            disabled={busy}
            onClick={onCancel}
          >
            {resolvedCancel}
          </Button>
          <Button
            type="button"
            variant="destructive"
            disabled={busy}
            onClick={onConfirm}
          >
            {resolvedConfirm}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

type ConfirmFn = (options: ConfirmOptions) => Promise<boolean>;

const ConfirmContext = React.createContext<ConfirmFn | null>(null);

export function ConfirmProvider({ children }: { children: React.ReactNode }) {
  const [state, setState] = React.useState<{
    options: ConfirmOptions;
    resolve: (ok: boolean) => void;
  } | null>(null);

  const confirm = React.useCallback<ConfirmFn>((options) => {
    return new Promise<boolean>((resolve) => {
      setState({ options, resolve });
    });
  }, []);

  function handleCancel() {
    if (!state) return;
    state.resolve(false);
    setState(null);
  }

  function handleConfirm() {
    if (!state) return;
    state.resolve(true);
    setState(null);
  }

  return (
    <ConfirmContext.Provider value={confirm}>
      {children}
      <ConfirmDialog
        open={Boolean(state)}
        title={state?.options.title ?? ""}
        detail={state?.options.detail}
        confirmText={state?.options.confirmText}
        cancelText={state?.options.cancelText}
        onCancel={handleCancel}
        onConfirm={handleConfirm}
      />
    </ConfirmContext.Provider>
  );
}

export function useConfirm(): ConfirmFn {
  const fn = React.useContext(ConfirmContext);
  if (!fn) {
    throw new Error("useConfirm must be used within ConfirmProvider");
  }
  return fn;
}
