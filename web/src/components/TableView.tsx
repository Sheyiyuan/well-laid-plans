import { useMemo, useState } from "react";
import { ArrowDown, ArrowUp, ArrowUpDown, Lock } from "lucide-react";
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
  BUCKETS,
  PRIORITIES,
  PRIORITY_META,
  URGENCIES,
  URGENCY_META,
} from "@/lib/constants";
import { getBucketLabel, getUrgencyLabel, useI18n } from "@/lib/i18n";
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
  transitionKey?: string;
  onSelectTask: (task: Task) => void;
  onPatchTask: (code: string, patch: UpdateTaskInput) => void;
}

type SortKey = "bucket" | "priority" | "urgency" | "updatedAt";
type SortDirection = "asc" | "desc";

interface SortState {
  key: SortKey;
  direction: SortDirection;
}

interface TaskGroup {
  key: string;
  label: string;
  tasks: Task[];
  doneCount: number;
}

const BUCKET_RANK: Record<Bucket, number> = {
  in_progress: 0,
  ready: 1,
  watch: 2,
  needs_decision: 3,
  done: 4,
};

const PRIORITY_RANK: Record<Priority, number> = {
  P0: 0,
  P1: 1,
  P2: 2,
  P3: 3,
};

const URGENCY_RANK: Record<Urgency, number> = {
  urgent: 0,
  soon: 1,
  normal: 2,
  none: 3,
};

function compareTasks(a: Task, b: Task, sort: SortState): number {
  let diff = 0;
  if (sort.key === "bucket") {
    diff = BUCKET_RANK[a.bucket] - BUCKET_RANK[b.bucket];
  } else if (sort.key === "priority") {
    diff = PRIORITY_RANK[a.priority] - PRIORITY_RANK[b.priority];
  } else if (sort.key === "urgency") {
    diff = URGENCY_RANK[a.urgency] - URGENCY_RANK[b.urgency];
  } else if (sort.key === "updatedAt") {
    const ta = a.updatedAt ? Date.parse(a.updatedAt) || 0 : 0;
    const tb = b.updatedAt ? Date.parse(b.updatedAt) || 0 : 0;
    diff = ta - tb;
  }
  if (diff === 0) {
    diff = a.code.localeCompare(b.code);
  }
  return sort.direction === "asc" ? diff : -diff;
}

export function TableView({
  tasks,
  allTasks,
  projectsById,
  groupByEpic,
  transitionKey,
  onSelectTask,
  onPatchTask,
}: TableViewProps) {
  const { locale, t, formatRelativeTime } = useI18n();
  const [sort, setSort] = useState<SortState | null>(null);

  function handleCycleSort(key: SortKey) {
    setSort((prev) => {
      if (!prev || prev.key !== key) {
        return { key, direction: key === "updatedAt" ? "desc" : "asc" };
      }
      const firstDir: SortDirection = key === "updatedAt" ? "desc" : "asc";
      const secondDir: SortDirection = firstDir === "asc" ? "desc" : "asc";
      if (prev.direction === firstDir) {
        return { key, direction: secondDir };
      }
      return null;
    });
  }

  const sortedTasks = useMemo(() => {
    if (!sort) return tasks;
    return [...tasks].sort((a, b) => compareTasks(a, b, sort));
  }, [tasks, sort]);

  const tasksByCode = useMemo(() => {
    const map = new Map<string, Task>();
    for (const item of allTasks ?? tasks) {
      map.set(item.code.toUpperCase(), item);
    }
    return map;
  }, [allTasks, tasks]);

  const groups = useMemo<TaskGroup[]>(() => {
    if (!groupByEpic) {
      return [
        {
          key: "__all__",
          label: "",
          tasks: sortedTasks,
          doneCount: sortedTasks.filter((item) => item.bucket === "done")
            .length,
        },
      ];
    }

    const map = new Map<string, Task[]>();
    for (const task of sortedTasks) {
      const key = task.epic?.trim() || "__none__";
      const list = map.get(key);
      if (list) list.push(task);
      else map.set(key, [task]);
    }

    const noEpicLabel = t("table.noEpic");
    const result: TaskGroup[] = [];
    for (const [key, list] of map.entries()) {
      result.push({
        key,
        label: key === "__none__" ? noEpicLabel : key,
        tasks: list,
        doneCount: list.filter((item) => item.bucket === "done").length,
      });
    }
    result.sort((a, b) => {
      if (a.key === "__none__") return 1;
      if (b.key === "__none__") return -1;
      return a.label.localeCompare(b.label, locale);
    });
    return result;
  }, [sortedTasks, groupByEpic, locale, t]);

  function renderSortButton(key: SortKey, label: string, alignRight = false) {
    const active = sort?.key === key;
    const dir = active ? sort.direction : null;
    return (
      <button
        type="button"
        onClick={() => handleCycleSort(key)}
        aria-label={t("table.sortBy", { column: label })}
        className={cn(
          "group inline-flex items-center gap-1 rounded px-0.5 py-0.5 text-[11px] font-normal transition-colors hover:text-fg focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-fg-muted cursor-pointer",
          alignRight && "flex-row-reverse",
          active ? "text-fg" : "text-fg-muted"
        )}
      >
        <span>{label}</span>
        {dir === "asc" ? (
          <ArrowUp className="h-3 w-3 shrink-0 text-fg" />
        ) : dir === "desc" ? (
          <ArrowDown className="h-3 w-3 shrink-0 text-fg" />
        ) : (
          <ArrowUpDown className="h-3 w-3 shrink-0 opacity-0 transition-opacity group-hover:opacity-60" />
        )}
      </button>
    );
  }

  function ariaSortFor(key: SortKey): "ascending" | "descending" | "none" {
    if (sort?.key !== key) return "none";
    return sort.direction === "asc" ? "ascending" : "descending";
  }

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
    const sep = t("table.depSeparator");
    const blockedTooltip =
      unresolvedDeps.length > 0
        ? t("table.blockedBy", { deps: unresolvedDeps.join(sep) })
        : task.dependsOn.length > 0
          ? t("table.blockedBy", { deps: task.dependsOn.join(sep) })
          : t("table.blockedFallback");

    return (
      <tr
        key={task.code}
        tabIndex={0}
        onClick={() => onSelectTask(task)}
        onKeyDown={(e) => {
          if (e.target !== e.currentTarget) return;
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            onSelectTask(task);
          }
        }}
        className={cn(
          "group border-b border-line transition-colors duration-100 hover:bg-surface-secondary/70 focus-visible:bg-surface-secondary/85 focus-visible:outline-none cursor-pointer",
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
                    {getBucketLabel(b, locale)}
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
                    {getUrgencyLabel(u, locale)}
                  </span>
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </td>

        {/* Next Action (hidden on < md) */}
        <td className="hidden md:table-cell max-w-[240px] py-2.5 pl-2 pr-1">
          {task.nextAction ? (
            <span className="block truncate text-[12px] text-fg-muted">
              {task.nextAction}
            </span>
          ) : (
            <span className="text-[12px] text-fg-subtle">—</span>
          )}
        </td>

        {/* Updated relative time (hidden on < lg) */}
        <td className="hidden lg:table-cell w-[72px] whitespace-nowrap py-2.5 pl-2 pr-1 text-right font-mono text-[11px] text-fg-muted tabular-nums">
          {task.updatedAt ? formatRelativeTime(task.updatedAt) : "—"}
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
              {t("table.code")}
            </th>
            <th className="py-2.5 px-1.5 sm:px-2 font-normal">
              {t("table.title")}
            </th>
            <th
              aria-sort={ariaSortFor("bucket")}
              className="py-2 px-1 sm:px-1.5 font-normal whitespace-nowrap"
            >
              {renderSortButton("bucket", t("table.status"))}
            </th>
            <th
              aria-sort={ariaSortFor("priority")}
              className="py-2 px-1 sm:px-1.5 font-normal whitespace-nowrap"
            >
              {renderSortButton("priority", t("table.priority"))}
            </th>
            <th
              aria-sort={ariaSortFor("urgency")}
              className="py-2 px-1 sm:px-1.5 font-normal whitespace-nowrap"
            >
              {renderSortButton("urgency", t("table.urgency"))}
            </th>
            <th className="hidden md:table-cell py-2.5 pl-2 pr-1 font-normal whitespace-nowrap">
              {t("table.nextAction")}
            </th>
            <th
              aria-sort={ariaSortFor("updatedAt")}
              className="hidden lg:table-cell py-2 pl-2 pr-1 text-right font-normal whitespace-nowrap"
            >
              {renderSortButton("updatedAt", t("table.updated"), true)}
            </th>
          </tr>
        </thead>

        {sortedTasks.length === 0 ? (
          <tbody
            key={transitionKey ? `${transitionKey}::empty` : "empty"}
            className={transitionKey ? "wlp-fade-in-fast" : undefined}
          >
            <tr>
              <td
                colSpan={7}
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
              <tbody
                key={
                  transitionKey
                    ? `${transitionKey}::${group.key}`
                    : group.key
                }
                className={transitionKey ? "wlp-fade-in-fast" : undefined}
              >
                <tr className="border-b border-line bg-surface-secondary/80">
                  <td colSpan={7} className="px-1 py-2">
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
          <tbody
            key={transitionKey ? `${transitionKey}::rows` : "rows"}
            className={transitionKey ? "wlp-fade-in-fast" : undefined}
          >
            {sortedTasks.map(renderRow)}
          </tbody>
        )}
      </table>
    </div>
  );
}
