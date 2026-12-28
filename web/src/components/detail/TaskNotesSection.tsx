import { useEffect, useMemo, useState } from "react";
import { Send, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useConfirm } from "@/components/ui/confirm-dialog";
import { Input } from "@/components/ui/input";
import { useI18n } from "@/lib/i18n";
import type { TaskNote } from "@/lib/types";

interface TaskNotesSectionProps {
  notes: TaskNote[];
  loading: boolean;
  onAddNote: (content: string) => Promise<boolean>;
  onDeleteNote: (noteId: string) => Promise<void>;
}

export function TaskNotesList({
  notes,
  loading,
  onDeleteNote,
}: Pick<TaskNotesSectionProps, "notes" | "loading" | "onDeleteNote">) {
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
              <p className="min-w-0 flex-1 whitespace-pre-wrap break-words leading-relaxed text-fg">
                {note.content}
              </p>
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
}: {
  onAddNote: (content: string) => Promise<boolean>;
  onBusyChange?: (busy: boolean) => void;
}) {
  const { t } = useI18n();
  const [noteInput, setNoteInput] = useState("");
  const [submitting, setSubmitting] = useState(false);

  const isBusy = noteInput.trim().length > 0 || submitting;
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
    if (!content || submitting) return;
    setSubmitting(true);
    try {
      const ok = await onAddNote(content);
      if (ok) setNoteInput("");
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <form
      onSubmit={handleSubmit}
      className="flex items-center gap-2 border-t border-line bg-surface-elevated px-5 pt-3 pb-[calc(0.75rem+env(safe-area-inset-bottom))]"
    >
      <Input
        value={noteInput}
        onChange={(e) => setNoteInput(e.target.value)}
        placeholder={t("detail.noteInputPlaceholder")}
        className="h-8 bg-surface-secondary border-line focus:bg-surface"
      />
      <Button
        type="submit"
        size="icon"
        disabled={!noteInput.trim() || submitting}
        aria-label={t("detail.sendNoteAria")}
        className="h-8 w-8 shrink-0"
      >
        <Send className="h-3.5 w-3.5" />
      </Button>
    </form>
  );
}
