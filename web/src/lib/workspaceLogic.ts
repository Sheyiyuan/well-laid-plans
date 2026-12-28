import { getTaskQuadrant } from "./constants";
import type {
  Bucket,
  Digest,
  EpicInfo,
  FilterState,
  Priority,
  Project,
  Quadrant,
  Task,
  Urgency,
} from "./types";

const URGENCY_WEIGHT: Record<Urgency, number> = {
  urgent: 0,
  soon: 1,
  normal: 2,
  none: 3,
};

const PRIORITY_WEIGHT: Record<Priority, number> = {
  P0: 0,
  P1: 1,
  P2: 2,
  P3: 3,
};

export interface LocalDepState {
  bucket: Bucket;
  archivedAt: string | null;
}

export function compareTasks(a: Task, b: Task): number {
  const uDiff = URGENCY_WEIGHT[a.urgency] - URGENCY_WEIGHT[b.urgency];
  if (uDiff !== 0) return uDiff;

  const pDiff = PRIORITY_WEIGHT[a.priority] - PRIORITY_WEIGHT[b.priority];
  if (pDiff !== 0) return pDiff;

  const aSort = a.sortOrder ?? 0;
  const bSort = b.sortOrder ?? 0;
  if (aSort !== bSort) return aSort - bSort;

  const aCreated = a.createdAt ?? "";
  const bCreated = b.createdAt ?? "";
  if (aCreated < bCreated) return -1;
  if (aCreated > bCreated) return 1;
  return a.code.localeCompare(b.code);
}

export function filterWorkspaceTasks(
  tasks: readonly Task[],
  filter: Partial<FilterState>
): Task[] {
  const qLower = filter.q?.trim().toLowerCase() ?? "";
  const archivedMode = filter.archived ?? "exclude";

  const matched = tasks.filter((task) => {
    const isArchived = task.archivedAt !== null && task.archivedAt !== undefined;
    if (archivedMode === "exclude" && isArchived) return false;
    if (archivedMode === "only" && !isArchived) return false;

    if (filter.projectId && task.projectId !== filter.projectId) {
      return false;
    }
    if (filter.bucket && task.bucket !== filter.bucket) {
      return false;
    }
    if (filter.type && task.type !== filter.type) {
      return false;
    }
    if (filter.quadrant && getTaskQuadrant(task) !== filter.quadrant) {
      return false;
    }
    if (filter.priority && task.priority !== filter.priority) {
      return false;
    }
    if (filter.urgency && task.urgency !== filter.urgency) {
      return false;
    }
    if (filter.epic && task.epic !== filter.epic) {
      return false;
    }
    if (filter.tags && filter.tags.length > 0) {
      const hasAllTags = filter.tags.every((tag) => task.tags.includes(tag));
      if (!hasAllTags) return false;
    }
    if (filter.unblockedOnly && task.isBlocked) {
      return false;
    }
    if (qLower) {
      const detail = task.detailMd ?? task.description ?? "";
      const haystack = [
        task.code,
        task.title,
        task.nextAction ?? "",
        detail,
        task.epic ?? "",
        ...task.tags,
      ]
        .join("\n")
        .toLowerCase();
      if (!haystack.includes(qLower)) {
        return false;
      }
    }
    return true;
  });

  matched.sort(compareTasks);
  return matched;
}

export function deriveDigest(
  allTasks: readonly Task[],
  filters: Partial<FilterState>
): Digest {
  // Scope digest by projectId, tags, type, epic, q — intentionally NOT bucket
  const scopedTasks = filterWorkspaceTasks(allTasks, {
    ...filters,
    bucket: undefined,
    archived: "exclude",
  });

  const counts: Record<Bucket, number> = {
    in_progress: 0,
    ready: 0,
    watch: 0,
    needs_decision: 0,
    done: 0,
  };
  const quadrants: Record<Quadrant, number> = {
    Q1: 0,
    Q2: 0,
    Q3: 0,
    Q4: 0,
  };

  let blockedCount = 0;
  let recommended: Task | null = null;
  let latestUpdatedAt = "";

  for (const task of scopedTasks) {
    counts[task.bucket] += 1;
    if (task.updatedAt && task.updatedAt > latestUpdatedAt) {
      latestUpdatedAt = task.updatedAt;
    }
    if (task.bucket !== "done") {
      quadrants[getTaskQuadrant(task)] += 1;
      if (task.isBlocked) {
        blockedCount += 1;
      }
    }
    if (!recommended && task.bucket === "ready" && !task.isBlocked) {
      recommended = task;
    }
  }

  return {
    total: scopedTasks.length,
    counts,
    quadrants,
    recommended,
    blockedCount,
    updatedAt: latestUpdatedAt,
  };
}

export function deriveAvailableTags(
  allTasks: readonly Task[],
  filteredTasks: readonly Task[],
  projectId: string | undefined,
  locale: string
): Array<{ name: string; count: number }> {
  const countMap = new Map<string, number>();

  for (const item of filteredTasks) {
    for (const tag of item.tags) {
      countMap.set(tag, (countMap.get(tag) ?? 0) + 1);
    }
  }

  for (const item of allTasks) {
    if (item.archivedAt !== null && item.archivedAt !== undefined) continue;
    if (projectId && item.projectId !== projectId) continue;
    for (const tag of item.tags) {
      if (!countMap.has(tag)) {
        countMap.set(tag, 0);
      }
    }
  }

  return Array.from(countMap.entries())
    .map(([name, count]) => ({ name, count }))
    .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name, locale));
}

export function deriveAvailableEpics(
  allTasks: readonly Task[],
  projectId: string | undefined,
  locale: string
): EpicInfo[] {
  const stats = new Map<string, { total: number; done: number }>();

  for (const item of allTasks) {
    if (item.archivedAt !== null && item.archivedAt !== undefined) continue;
    if (projectId && item.projectId !== projectId) continue;
    const epicName = item.epic?.trim();
    if (!epicName) continue;
    const entry = stats.get(epicName) ?? { total: 0, done: 0 };
    entry.total += 1;
    if (item.bucket === "done") {
      entry.done += 1;
    }
    stats.set(epicName, entry);
  }

  return Array.from(stats.entries())
    .map(([name, st]) => ({ name, total: st.total, done: st.done }))
    .sort((a, b) => a.name.localeCompare(b.name, locale));
}

export function deriveProjectCounts(
  allTasks: readonly Task[]
): Record<string, number> {
  const byProject: Record<string, number> = {};
  for (const task of allTasks) {
    if (task.archivedAt !== null && task.archivedAt !== undefined) continue;
    byProject[task.projectId] = (byProject[task.projectId] ?? 0) + 1;
  }
  return byProject;
}

export function applyProjectCounts(
  projects: readonly Project[],
  projectCounts: Readonly<Record<string, number>>
): Project[] {
  return projects.map((project) => {
    const activeCount = projectCounts[project.id] ?? 0;
    const prevActive = project.activeTaskCount ?? activeCount;
    const prevTotal = project.taskCount ?? prevActive;
    const archivedForProject = Math.max(0, prevTotal - prevActive);
    const nextTotal = activeCount + archivedForProject;
    if (
      project.activeTaskCount === activeCount &&
      project.taskCount === nextTotal
    ) {
      return project;
    }
    return {
      ...project,
      activeTaskCount: activeCount,
      taskCount: nextTotal,
    };
  });
}

export interface RecomputeDepsOptions {
  changedCodes?: Iterable<string>;
  selfChangedCodes?: Iterable<string>;
  extraDepStates?: ReadonlyMap<string, LocalDepState>;
  removedCodes?: ReadonlySet<string>;
}

/**
 * Recompute `isBlocked` and `cancelledDeps` locally for affected tasks after
 * optimistic mutations (bucket change, archive/restore, dependsOn edit, delete),
 * matching `evaluateDependencies` in `src/core/logic.ts` while preserving known
 * archived-done and archived-cancelled dependency states for tasks outside the
 * active task snapshot.
 */
export function recomputeTaskDependencies(
  allTasks: readonly Task[],
  opts: RecomputeDepsOptions
): Task[] {
  const changedSet = new Set<string>();
  if (opts.changedCodes) {
    for (const c of opts.changedCodes) {
      const norm = c.trim().toUpperCase();
      if (norm) changedSet.add(norm);
    }
  }
  const selfChangedSet = new Set<string>();
  if (opts.selfChangedCodes) {
    for (const c of opts.selfChangedCodes) {
      const norm = c.trim().toUpperCase();
      if (norm) selfChangedSet.add(norm);
    }
  }
  const removedSet = new Set<string>();
  if (opts.removedCodes) {
    for (const c of opts.removedCodes) {
      const norm = c.trim().toUpperCase();
      if (norm) removedSet.add(norm);
    }
  }

  if (
    changedSet.size === 0 &&
    selfChangedSet.size === 0 &&
    removedSet.size === 0
  ) {
    return allTasks as Task[];
  }

  const stateByCode = new Map<string, LocalDepState>();
  for (const task of allTasks) {
    stateByCode.set(task.code.trim().toUpperCase(), {
      bucket: task.bucket,
      archivedAt: task.archivedAt ?? null,
    });
  }
  if (opts.extraDepStates) {
    for (const [code, state] of opts.extraDepStates.entries()) {
      const norm = code.trim().toUpperCase();
      if (!stateByCode.has(norm)) {
        stateByCode.set(norm, state);
      }
    }
  }

  let anyChanged = false;
  const nextTasks = allTasks.map((task) => {
    const taskCodeNorm = task.code.trim().toUpperCase();
    const origDependsOn = task.dependsOn ?? [];
    const nextDependsOn =
      removedSet.size > 0
        ? origDependsOn.filter(
            (dep) => !removedSet.has(dep.trim().toUpperCase())
          )
        : origDependsOn;
    const removedSome = nextDependsOn.length !== origDependsOn.length;

    const touchesChanged =
      removedSome ||
      selfChangedSet.has(taskCodeNorm) ||
      nextDependsOn.some((dep) => changedSet.has(dep.trim().toUpperCase()));

    if (!touchesChanged) {
      return task;
    }

    const prevCancelled = new Set(
      (task.cancelledDeps ?? []).map((c) => c.trim().toUpperCase())
    );
    const prevDepends = new Set(
      origDependsOn.map((d) => d.trim().toUpperCase())
    );
    const wasUnblocked = !task.isBlocked;

    let isBlocked = false;
    const cancelledDeps: string[] = [];

    for (const depCode of nextDependsOn) {
      const norm = depCode.trim().toUpperCase();
      const depState = stateByCode.get(norm);
      if (depState) {
        if (depState.bucket === "done") {
          continue;
        }
        if (depState.archivedAt !== null) {
          cancelledDeps.push(depCode);
          continue;
        }
        isBlocked = true;
        continue;
      }

      // Dependency is not in active tasks or extraDepStates:
      // 1) Previously known cancelled archived task -> stays cancelled.
      if (prevCancelled.has(norm)) {
        cancelledDeps.push(depCode);
        continue;
      }
      // 2) Previously in dependsOn while task was unblocked -> archived-done task.
      if (wasUnblocked && prevDepends.has(norm)) {
        continue;
      }
      // 3) Unknown / external free-text blocker.
      isBlocked = true;
    }

    const prevCancelledList = task.cancelledDeps ?? [];
    const cancelledSame =
      cancelledDeps.length === prevCancelledList.length &&
      cancelledDeps.every((val, idx) => val === prevCancelledList[idx]);

    if (
      !removedSome &&
      Boolean(task.isBlocked) === isBlocked &&
      cancelledSame
    ) {
      return task;
    }

    anyChanged = true;
    return {
      ...task,
      dependsOn: nextDependsOn,
      isBlocked,
      cancelledDeps,
    };
  });

  return anyChanged ? nextTasks : (allTasks as Task[]);
}

export function stripTaskDetail(task: Task): Task {
  if (task.detailMd === undefined && task.description === undefined) {
    return task;
  }
  const { detailMd: _d, description: _desc, ...compact } = task;
  return compact;
}

export function getMaxUpdatedAt(tasks: readonly Task[]): string {
  let max = "";
  for (const task of tasks) {
    if (task.updatedAt && task.updatedAt > max) {
      max = task.updatedAt;
    }
  }
  return max;
}

export function computeActiveUpdatedChecksum(tasks: readonly Task[]): string {
  let secSum = 0;
  let msSum = 0;
  for (const task of tasks) {
    if (task.archivedAt !== null && task.archivedAt !== undefined) continue;
    const raw = task.updatedAt;
    if (!raw) continue;
    const ms = Date.parse(raw);
    if (Number.isFinite(ms)) {
      secSum += Math.floor(ms / 1000);
      const frac = Number.parseInt(raw.slice(20, 23), 10);
      if (Number.isFinite(frac)) {
        msSum += frac;
      }
    }
  }
  return `${secSum}.${msSum}`;
}
