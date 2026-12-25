import { Lock } from "lucide-react";
import { BucketPill, PriorityPill, UrgencyPill } from "@/components/TaskIcons";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import type { Project, Task } from "@/lib/types";
import { cn } from "@/lib/utils";

export interface MatrixListScope {
  badge?: string;
  title: string;
  tasks: Task[];
}

interface QuadrantListDialogProps {
  scope: MatrixListScope | null;
  projectsById: Record<string, Project>;
  onClose: () => void;
  onSelectTask: (task: Task) => void;
}

export function QuadrantListDialog({
  scope,
  projectsById,
  onClose,
  onSelectTask,
}: QuadrantListDialogProps) {
  return (
    <Dialog open={Boolean(scope)} onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="max-w-[560px] p-0 overflow-hidden gap-0">
        {scope && (
          <>
            <DialogHeader className="border-b border-line px-5 py-3.5 pr-12">
              <DialogTitle className="flex items-center gap-2 text-[14px] font-semibold">
                {scope.badge && (
                  <span className="font-mono text-fg-muted">{scope.badge}</span>
                )}
                <span>{scope.title}</span>
                <span className="font-mono text-[12px] font-normal text-fg-muted tabular-nums">
                  {scope.tasks.length}
                </span>
              </DialogTitle>
              <DialogDescription className="sr-only">
                {scope.title}
              </DialogDescription>
            </DialogHeader>

            <div className="max-h-[60vh] overflow-y-auto divide-y divide-line">
              {scope.tasks.length === 0 ? (
                <div className="py-12 text-center text-xs text-fg-subtle">
                  —
                </div>
              ) : (
                scope.tasks.map((task) => {
                  const project = projectsById[task.projectId];
                  const isDone = task.bucket === "done";
                  return (
                    <button
                      key={task.code}
                      type="button"
                      onClick={() => {
                        onClose();
                        onSelectTask(task);
                      }}
                      className={cn(
                        "flex w-full items-center justify-between gap-3 px-5 py-2.5 text-left transition-colors hover:bg-surface-hover cursor-pointer",
                        isDone && "opacity-55"
                      )}
                    >
                      <div className="flex min-w-0 items-center gap-2">
                        {project && (
                          <span
                            className="h-1.5 w-1.5 rounded-full shrink-0 opacity-70"
                            style={{
                              backgroundColor: project.color || "#52525B",
                            }}
                          />
                        )}
                        <span className="font-mono text-[11.5px] text-fg-muted shrink-0">
                          {task.code}
                        </span>
                        {task.isBlocked && (
                          <Lock className="h-3 w-3 shrink-0 text-danger" />
                        )}
                        <span
                          className={cn(
                            "truncate text-[13px] font-medium text-fg",
                            isDone && "line-through text-fg-muted"
                          )}
                        >
                          {task.title}
                        </span>
                      </div>

                      <div className="flex items-center gap-2.5 shrink-0">
                        <BucketPill bucket={task.bucket} />
                        <PriorityPill priority={task.priority} />
                        <UrgencyPill urgency={task.urgency} />
                      </div>
                    </button>
                  );
                })
              )}
            </div>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}
