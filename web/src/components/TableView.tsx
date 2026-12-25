import { useMemo } from "react";
import { Lock } from "lucide-react";
import {
  BucketPill,
  PriorityPill,
  StatusGlyph,
  UrgencyPill,
} from "@/components/TaskIcons";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import {
  BUCKET_META,
  BUCKETS,
  PRIORITIES,
  PRIORITY_META,
  URGENCIES,
  URGENCY_META,
} from "@/lib/constants";
import type {
  Bucket,
  Priority,
  Project,
  Task,
  UpdateTaskInput,
  Urgency,
} from "@/lib/types";
import { cn } from "@/lib/utils";

interface TableViewProps {
  tasks: Task[];
  allTasks?: Task[];
  projectsById: Record<string, Project>;
  groupByEpic: boolean;
  onSelectTask: (task: Task) => void;
  onPatchTask: (code: string, patch: UpdateTaskInput) => void;
}

interface TaskGroup {
  key: string;
  label: string;
  tasks: Task[];
  doneCount: number;
}

export function TableView({
  tasks,
  allTasks,
  projectsById,
  groupByEpic,
  onSelectTask,
  onPatchTask,
}: TableViewProps) {
  const tasksByCode = useMemo(() => {
    const map = new Map<string, Task>();
    for (const t of allTasks ?? tasks) {
      map.set(t.code.toUpperCase(), t);
    }
    return map;
  }, [allTasks, tasks]);

  const groups = useMemo<TaskGroup[]>(() => {
    if (!groupByEpic) {
      return [
        {
          key: "__all__",
          label: "",
          tasks,
          doneCount: tasks.filter((t) => t.bucket === "done").length,
        },
      ];
    }

    const map = new Map<string, Task[]>();
    for (const task of tasks) {
      const key = task.epic?.trim() || "__none__";
      const list = map.get(key);
      if (list) list.push(task);
      else map.set(key, [task]);
    }

    const result: TaskGroup[] = [];
    for (const [key, list] of map.entries()) {
      result.push({
        key,
        label: key === "__none__" ? "未归属系列" : key,
        tasks: list,
        doneCount: list.filter((t) => t.bucket === "done").length,
      });
    }
    result.sort((a, b) => {
      if (a.key === "__none__") return 1;
      if (b.key === "__none__") return -1;
      return a.label.localeCompare(b.label, "zh-CN");
    });
    return result;
  }, [tasks, groupByEpic]);

  function renderRow(task: Task) {
    const project = projectsById[task.projectId];
    const isDone = task.bucket === "done";
    const cancelledSet = task.cancelledDeps?.length
      ? new Set(task.cancelledDeps.map((c) => c.toUpperCase()))
      : null;
    const unresolvedDeps = task.dependsOn.filter((dep) => {
      const upper = dep.toUpperCase();
      if (cancelledSet?.has(upper)) return false;
      const depTask = tasksByCode.get(upper);
      if (depTask?.bucket === "done") return false;
      return true;
    });
    const blockedTooltip =
      unresolvedDeps.length > 0
        ? `阻塞于 ${unresolvedDeps.join("、")}`
        : task.dependsOn.length > 0
          ? `阻塞于 ${task.dependsOn.join("、")}`
          : "存在未解决依赖";

    return (
      <tr
        key={task.code}
        onClick={() => onSelectTask(task)}
        className={cn(
          "group border-b border-line transition-colors duration-100 hover:bg-surface-secondary/70 cursor-pointer",
          isDone && "opacity-55"
        )}
      >
        {/* Code (+ Lock when blocked) */}
        <td className="w-[82px] sm:w-[96px] whitespace-nowrap py-2.5 pl-1 pr-1.5 sm:pr-2">
          <div className="flex items-center gap-1.5">
            {project && (
              <span
                className="h-1.5 w-1.5 rounded-full shrink-0 opacity-70"
                style={{ backgroundColor: project.color || "#52525B" }}
              />
            )}
            <span className="font-mono text-[12px] text-fg-muted">
              {task.code}
            </span>
            {task.isBlocked && (
              <Tooltip>
                <TooltipTrigger asChild>
                  <span className="inline-flex items-center text-danger">
                    <Lock className="h-3 w-3" />
                  </span>
                </TooltipTrigger>
                <TooltipContent>{blockedTooltip}</TooltipContent>
              </Tooltip>
            )}
          </div>
        </td>

        {/* Title / Epic / up to 2 Tags */}
        <td className="min-w-[180px] sm:min-w-[260px] py-2.5 px-1.5 sm:px-2">
          <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
            <span
              className={cn(
                "text-[13.5px] font-medium text-fg leading-snug",
                isDone && "line-through text-fg-muted"
              )}
            >
              {task.title}
            </span>
            {task.epic && !groupByEpic && (
              <span className="text-[11.5px] text-fg-muted">
                · {task.epic}
              </span>
            )}
            {task.tags.slice(0, 2).map((tag) => (
              <span key={tag} className="text-[11.5px] text-fg-muted">
                #{tag}
              </span>
            ))}
          </div>
        </td>

        {/* Bucket inline select */}
        <td
          className="w-[96px] sm:w-[108px] whitespace-nowrap py-2 px-1 sm:px-1.5"
          onClick={(e) => e.stopPropagation()}
        >
          <Select
            value={task.bucket}
            onValueChange={(v) =>
              onPatchTask(task.code, { bucket: v as Bucket })
            }
          >
            <SelectTrigger
              hideChevron
              className="h-6.5 w-auto border-transparent bg-transparent px-1 sm:px-1.5 shadow-none hover:bg-surface-hover focus:border-transparent"
            >
              <SelectValue>
                <BucketPill bucket={task.bucket} />
              </SelectValue>
            </SelectTrigger>
            <SelectContent>
              {BUCKETS.map((b) => (
                <SelectItem key={b} value={b}>
                  <span className="inline-flex items-center gap-2 whitespace-nowrap">
                    <StatusGlyph bucket={b} size={9} />
                    {BUCKET_META[b].label}
                  </span>
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </td>

        {/* Priority inline select */}
        <td
          className="w-[52px] sm:w-[62px] whitespace-nowrap py-2 px-1 sm:px-1.5"
          onClick={(e) => e.stopPropagation()}
        >
          <Select
            value={task.priority}
            onValueChange={(v) =>
              onPatchTask(task.code, { priority: v as Priority })
            }
          >
            <SelectTrigger
              hideChevron
              className="h-6.5 w-auto border-transparent bg-transparent px-1 sm:px-1.5 shadow-none hover:bg-surface-hover focus:border-transparent"
            >
              <SelectValue>
                <PriorityPill priority={task.priority} />
              </SelectValue>
            </SelectTrigger>
            <SelectContent>
              {PRIORITIES.map((p) => (
                <SelectItem key={p} value={p}>
                  <span className="inline-flex items-center gap-2 whitespace-nowrap">
                    <span
                      className={cn(
                        "h-1.5 w-1.5 rounded-full",
                        PRIORITY_META[p].dot
                      )}
                    />
                    {p}
                  </span>
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </td>

        {/* Urgency inline select */}
        <td
          className="w-[76px] sm:w-[88px] whitespace-nowrap py-2 px-1 sm:px-1.5"
          onClick={(e) => e.stopPropagation()}
        >
          <Select
            value={task.urgency}
            onValueChange={(v) =>
              onPatchTask(task.code, { urgency: v as Urgency })
            }
          >
            <SelectTrigger
              hideChevron
              className="h-6.5 w-auto border-transparent bg-transparent px-1 sm:px-1.5 shadow-none hover:bg-surface-hover focus:border-transparent"
            >
              <SelectValue>
                <UrgencyPill urgency={task.urgency} />
              </SelectValue>
            </SelectTrigger>
            <SelectContent>
              {URGENCIES.map((u) => (
                <SelectItem key={u} value={u}>
                  <span className="inline-flex items-center gap-2 whitespace-nowrap">
                    <span
                      className={cn(
                        "h-1.5 w-1.5 rounded-full",
                        URGENCY_META[u].dot
                      )}
                    />
                    {URGENCY_META[u].label}
                  </span>
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </td>

        {/* Next Action (hidden on < md) */}
        <td className="hidden md:table-cell max-w-[260px] py-2.5 pl-2 pr-1">
          {task.nextAction ? (
            <span className="block truncate text-[12px] text-fg-muted">
              {task.nextAction}
            </span>
          ) : (
            <span className="text-[12px] text-fg-subtle">—</span>
          )}
        </td>
      </tr>
    );
  }

  return (
    <div className="w-full overflow-x-auto">
      <table className="w-full border-collapse text-left">
        <thead>
          <tr className="border-b border-line text-[11px] font-normal text-fg-muted">
            <th className="py-2.5 pl-1 pr-1.5 sm:pr-2 font-normal whitespace-nowrap">
              编号
            </th>
            <th className="py-2.5 px-1.5 sm:px-2 font-normal">标题</th>
            <th className="py-2.5 px-1 sm:px-1.5 font-normal whitespace-nowrap">
              状态
            </th>
            <th className="py-2.5 px-1 sm:px-1.5 font-normal whitespace-nowrap">
              优先级
            </th>
            <th className="py-2.5 px-1 sm:px-1.5 font-normal whitespace-nowrap">
              紧急度
            </th>
            <th className="hidden md:table-cell py-2.5 pl-2 pr-1 font-normal whitespace-nowrap">
              下一步
            </th>
          </tr>
        </thead>

        {tasks.length === 0 ? (
          <tbody>
            <tr>
              <td
                colSpan={6}
                className="py-16 text-center text-xs text-fg-subtle"
              >
                —
              </td>
            </tr>
          </tbody>
        ) : groupByEpic ? (
          groups.map((group) => {
            const pct =
              group.tasks.length > 0
                ? Math.round((group.doneCount / group.tasks.length) * 100)
                : 0;
            return (
              <tbody key={group.key}>
                <tr className="border-b border-line bg-surface-secondary/80">
                  <td colSpan={6} className="px-1 py-2">
                    <div className="flex items-center gap-2.5">
                      <span className="text-[12px] font-medium text-fg">
                        {group.label}
                      </span>
                      <span className="h-1 w-14 overflow-hidden rounded-full bg-line-strong">
                        <span
                          className="block h-full bg-primary transition-all duration-300"
                          style={{ width: `${pct}%` }}
                        />
                      </span>
                      <span className="font-mono text-[11px] text-fg-muted tabular-nums">
                        {group.doneCount}/{group.tasks.length}
                      </span>
                    </div>
                  </td>
                </tr>
                {group.tasks.map(renderRow)}
              </tbody>
            );
          })
        ) : (
          <tbody>{tasks.map(renderRow)}</tbody>
        )}
      </table>
    </div>
  );
}
