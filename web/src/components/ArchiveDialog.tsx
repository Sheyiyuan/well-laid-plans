import { useCallback, useEffect, useRef, useState } from "react";
import { ArchiveRestore, Search, Trash2, X } from "lucide-react";
import { StatusGlyph } from "@/components/TaskIcons";
import { Button } from "@/components/ui/button";
import { useConfirm } from "@/components/ui/confirm-dialog";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { useToast } from "@/components/ui/toast";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { api, getErrorMessage, isAbortError, isUnauthorizedError } from "@/lib/api";
import { formatRelativeTime } from "@/lib/constants";
import type { Project, Task } from "@/lib/types";
import { cn } from "@/lib/utils";

interface ArchiveDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  projectsById: Record<string, Project>;
  onSelectTask: (task: Task) => void;
  onChanged: () => void;
  refreshSignal: number;
}

export function ArchiveDialog({
  open,
  onOpenChange,
  projectsById,
  onSelectTask,
  onChanged,
  refreshSignal,
}: ArchiveDialogProps) {
  const confirm = useConfirm();
  const toast = useToast();
  const [tasks, setTasks] = useState<Task[]>([]);
  const [query, setQuery] = useState("");
  const [loading, setLoading] = useState(false);
  const abortRef = useRef<AbortController | null>(null);
  const seqRef = useRef(0);

  const loadArchived = useCallback(
    async (q: string) => {
      abortRef.current?.abort();
      const controller = new AbortController();
      abortRef.current = controller;
      const seq = ++seqRef.current;

      setLoading(true);
      try {
        const list = await api.getArchivedTasks(
          q.trim() || undefined,
          controller.signal
        );
        if (seq !== seqRef.current) return;
        setTasks(list);
      } catch (err) {
        if (seq !== seqRef.current || isAbortError(err)) return;
        if (!isUnauthorizedError(err)) {
          toast.error(getErrorMessage(err, "加载归档列表失败"));
        }
      } finally {
        if (seq === seqRef.current) {
          setLoading(false);
        }
      }
    },
    [toast]
  );

  useEffect(() => {
    if (!open) {
      abortRef.current?.abort();
      return;
    }
    const timer = window.setTimeout(
      () => {
        void loadArchived(query);
      },
      query ? 160 : 0
    );
    return () => {
      window.clearTimeout(timer);
      abortRef.current?.abort();
    };
  }, [open, query, refreshSignal, loadArchived]);

  async function handleRestore(task: Task) {
    setTasks((prev) => prev.filter((t) => t.code !== task.code));
    try {
      await api.updateTask(task.code, { archived: false });
      onChanged();
    } catch (err) {
      if (!isUnauthorizedError(err)) {
        toast.error(getErrorMessage(err, "恢复需求失败"));
      }
      void loadArchived(query);
    }
  }

  async function handleDelete(task: Task) {
    const ok = await confirm({
      title: `删除需求 ${task.code}`,
      detail: "删除后无法恢复",
      confirmText: "删除",
    });
    if (!ok) return;

    setTasks((prev) => prev.filter((t) => t.code !== task.code));
    try {
      await api.deleteTask(task.code);
      onChanged();
    } catch (err) {
      if (!isUnauthorizedError(err)) {
        toast.error(getErrorMessage(err, "删除需求失败"));
      }
      void loadArchived(query);
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-2xl gap-0 overflow-hidden p-0">
        <DialogHeader className="border-b border-line px-5 py-3.5 pr-12">
          <DialogTitle className="flex items-center gap-2 text-[14.5px] font-semibold">
            <span>归档</span>
            <span className="font-mono text-[12px] font-normal text-fg-muted tabular-nums">
              {tasks.length}
            </span>
          </DialogTitle>
        </DialogHeader>

        {/* Search row */}
        <div className="border-b border-line px-5 py-2.5">
          <div className="relative">
            <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-fg-muted" />
            <input
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="搜索已归档需求"
              className="h-8 w-full rounded-md border border-line-strong bg-surface-secondary pl-8 pr-7 text-[12.5px] text-fg placeholder:text-fg-subtle transition-colors focus:border-fg-muted focus:bg-surface focus:outline-none"
            />
            {query && (
              <button
                type="button"
                onClick={() => setQuery("")}
                className="absolute right-2 top-1/2 -translate-y-1/2 text-fg-muted hover:text-fg cursor-pointer"
              >
                <X className="h-3 w-3" />
              </button>
            )}
          </div>
        </div>

        {/* Archived task list */}
        <div className="max-h-[60vh] overflow-y-auto divide-y divide-line">
          {loading && tasks.length === 0 ? (
            <div className="py-12 text-center text-xs text-fg-subtle">—</div>
          ) : tasks.length === 0 ? (
            <div className="py-12 text-center text-xs text-fg-subtle">—</div>
          ) : (
            tasks.map((task) => {
              const project = projectsById[task.projectId];
              const isCancelled = task.bucket !== "done";
              return (
                <div
                  key={task.code}
                  onClick={() => onSelectTask(task)}
                  className="group flex items-center justify-between gap-3 px-5 py-2.5 transition-colors hover:bg-surface-hover cursor-pointer"
                >
                  <div className="flex min-w-0 flex-1 items-center gap-2">
                    {project && (
                      <span
                        className="h-1.5 w-1.5 rounded-full shrink-0 opacity-70"
                        style={{ backgroundColor: project.color || "#52525B" }}
                      />
                    )}
                    <span className="font-mono text-[11.5px] text-fg-muted shrink-0">
                      {task.code}
                    </span>
                    <StatusGlyph bucket={task.bucket} size={9} />
                    <span
                      className={cn(
                        "truncate text-[13px] font-medium text-fg",
                        !isCancelled && "text-fg-muted"
                      )}
                    >
                      {task.title}
                    </span>
                    {isCancelled && (
                      <span className="shrink-0 text-[11px] font-normal text-fg-muted">
                        已取消
                      </span>
                    )}
                  </div>

                  <div
                    className="flex items-center gap-1.5 shrink-0"
                    onClick={(e) => e.stopPropagation()}
                  >
                    {task.archivedAt && (
                      <span className="mr-1 font-mono text-[11px] text-fg-muted tabular-nums">
                        {formatRelativeTime(task.archivedAt)}
                      </span>
                    )}

                    <Tooltip>
                      <TooltipTrigger asChild>
                        <Button
                          type="button"
                          size="icon-sm"
                          variant="ghost"
                          onClick={() => void handleRestore(task)}
                          aria-label={`恢复 ${task.code}`}
                          className="h-6.5 w-6.5 text-fg-muted hover:text-fg"
                        >
                          <ArchiveRestore className="h-3.5 w-3.5" />
                        </Button>
                      </TooltipTrigger>
                      <TooltipContent>恢复</TooltipContent>
                    </Tooltip>

                    <Tooltip>
                      <TooltipTrigger asChild>
                        <Button
                          type="button"
                          size="icon-sm"
                          variant="ghost"
                          onClick={() => void handleDelete(task)}
                          aria-label={`永久删除 ${task.code}`}
                          className="h-6.5 w-6.5 text-fg-muted hover:text-danger"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </Button>
                      </TooltipTrigger>
                      <TooltipContent>永久删除</TooltipContent>
                    </Tooltip>
                  </div>
                </div>
              );
            })
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
