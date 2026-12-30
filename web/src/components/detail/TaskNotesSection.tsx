import { useEffect, useMemo, useRef, useState } from "react";
import { ImagePlus, LoaderCircle, Send, X } from "lucide-react";
import { MarkdownPreview } from "@/components/MarkdownPreview";
import { Button } from "@/components/ui/button";
import { useConfirm } from "@/components/ui/confirm-dialog";
import { Input } from "@/components/ui/input";
import { useToast } from "@/components/ui/toast";
import { clipboardImage, IMAGE_TYPES } from "@/lib/imageCompress";
import { useI18n } from "@/lib/i18n";
import type { TaskAttachment, TaskNote } from "@/lib/types";
import { cn } from "@/lib/utils";

interface TaskNotesSectionProps {
  notes: TaskNote[];
  attachments: TaskAttachment[];
  loading: boolean;
  onDeleteNote: (noteId: string) => Promise<void>;
}

export function TaskNotesList({
  notes,
  attachments,
  loading,
  onDeleteNote,
}: TaskNotesSectionProps) {
  const confirm = useConfirm();
  const { t, formatRelativeTime } = useI18n();

  const sortedNotes = useMemo(() => {
    return [...notes].sort(
      (a, b) =>
        new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()
    );
  }, [notes]);

  async function handleConfirmDelete(noteId: string) {
    const ok = await confirm({
      title: t("detail.deleteNoteTitle"),
      confirmText: t("common.delete"),
    });
    if (!ok) return;
    await onDeleteNote(noteId);
  }

  return (
    <div className="space-y-2 border-t border-line pt-4">
      <div className="flex items-center justify-between">
        <span className="text-[11.5px] font-medium text-fg-muted">
          {t("detail.notes")}
        </span>
        <span className="font-mono text-[11px] text-fg-subtle tabular-nums">
          {sortedNotes.length}
        </span>
      </div>

      {loading && sortedNotes.length === 0 ? (
        <div className="h-8 rounded-md bg-surface-secondary animate-pulse" />
      ) : (
        <div className="divide-y divide-line">
          {sortedNotes.map((note) => (
            <div
              key={note.id}
              className="group flex items-start justify-between gap-2 py-2 text-[12.5px]"
            >
              <MarkdownPreview
                imagesOnly
                content={note.content}
                attachments={attachments}
                className="min-w-0 flex-1 leading-relaxed text-fg"
              />
              <div className="flex items-center gap-1 shrink-0 pt-0.5">
                <span className="font-mono text-[10.5px] text-fg-muted">
                  {formatRelativeTime(note.createdAt)}
                </span>
                <button
                  type="button"
                  onClick={() => void handleConfirmDelete(note.id)}
                  aria-label={t("detail.deleteNoteAria")}
                  className="inline-flex h-5 w-5 items-center justify-center rounded text-fg-subtle opacity-0 transition-opacity hover:text-danger group-hover:opacity-100 focus-visible:opacity-100 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-fg-muted cursor-pointer"
                >
                  <X className="h-3 w-3" />
                </button>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

export function TaskNoteComposer({
  onAddNote,
  onBusyChange,
  storageEnabled,
}: {
  onAddNote: (content: string, file?: File) => Promise<boolean>;
  onBusyChange?: (busy: boolean) => void;
  storageEnabled: boolean;
}) {
  const { t } = useI18n();
  const toast = useToast();
  const picker = useRef<HTMLInputElement>(null);
  const [noteInput, setNoteInput] = useState("");
  const [pending, setPending] = useState<File>();
  const [preview, setPreview] = useState<string>();
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    if (!pending) return;
    const url = URL.createObjectURL(pending);
    setPreview(url);
    return () => URL.revokeObjectURL(url);
  }, [pending]);

  function selectImage(file: File) {
    if (!IMAGE_TYPES.includes(file.type)) {
      toast.error(t("image.unsupported"));
      return;
    }
    setPending(file);
  }

  const hasDraft = noteInput.trim().length > 0 || !!pending;
  const isBusy = hasDraft || submitting;
  useEffect(() => {
    onBusyChange?.(isBusy);
  }, [isBusy, onBusyChange]);

  useEffect(() => {
    return () => {
      onBusyChange?.(false);
    };
  }, [onBusyChange]);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    const content = noteInput.trim();
    if (!hasDraft || submitting) return;
    setSubmitting(true);
    try {
      const ok = await onAddNote(content, pending);
      if (ok) {
        setNoteInput("");
        setPending(undefined);
      }
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <form
      onSubmit={handleSubmit}
      className="flex items-center gap-2 border-t border-line bg-surface-elevated px-5 pt-3 pb-[calc(0.75rem+env(safe-area-inset-bottom))]"
    >
      <div className="relative min-w-0 flex-1">
        <Input
          value={noteInput}
          disabled={submitting}
          onChange={(e) => setNoteInput(e.target.value)}
          onPaste={(e) => {
            if (!storageEnabled) return;
            const file = clipboardImage(e.clipboardData);
            if (!file) return;
            e.preventDefault();
            selectImage(file);
          }}
          placeholder={t("detail.noteInputPlaceholder")}
          className={cn(
            "h-8 border-line bg-surface-secondary focus:bg-surface",
            storageEnabled && "pr-11"
          )}
        />
        {storageEnabled && (
          <>
            <input
              ref={picker}
              type="file"
              accept={IMAGE_TYPES.join(",")}
              hidden
              onChange={(e) => {
                const file = e.target.files?.[0];
                if (file) selectImage(file);
                e.target.value = "";
              }}
            />
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              disabled={submitting}
              className="absolute top-0.5 right-1 w-9 text-fg-muted"
              title={pending ? pending.name : t("image.attach")}
              aria-label={pending ? t("image.remove") : t("image.attach")}
              onClick={() => pending ? setPending(undefined) : picker.current?.click()}
            >
              {pending ? (
                <>
                  <img src={preview} alt={pending.name} className="h-6 w-8 rounded object-cover" />
                  <X className="absolute -top-0.5 -right-0.5 h-3.5 w-3.5 rounded-full border border-line bg-surface-elevated text-fg" />
                </>
              ) : (
                <ImagePlus className="h-4 w-4" />
              )}
            </Button>
          </>
        )}
      </div>
      <Button
        type="submit"
        size="icon"
        disabled={!hasDraft || submitting}
        aria-label={t("detail.sendNoteAria")}
        className="h-8 w-8 shrink-0"
      >
        {submitting ? (
          <LoaderCircle className="h-3.5 w-3.5 animate-spin" />
        ) : (
          <Send className="h-3.5 w-3.5" />
        )}
      </Button>
    </form>
  );
}
