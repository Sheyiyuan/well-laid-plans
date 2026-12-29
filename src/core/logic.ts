import type { ProjectRow, SavedViewRow, TaskNoteRow, TaskRow } from "../db/schema.js";
import type {
  Bucket,
  Digest,
  EpicSummary,
  ExternalRef,
  Priority,
  Project,
  Quadrant,
  SavedView,
  SavedViewFilters,
  Task,
  TaskFilter,
  TaskNote,
  TaskSummary,
  TaskType,
  Urgency,
} from "./types.js";
import { BUCKETS, PRIORITIES, TASK_TYPES, URGENCIES } from "./types.js";

export const URGENCY_WEIGHT: Record<Urgency, number> = {
  urgent: 0,
  soon: 1,
  normal: 2,
  none: 3,
};

export const PRIORITY_WEIGHT: Record<Priority, number> = {
  P0: 0,
  P1: 1,
  P2: 2,
  P3: 3,
};

export function deriveQuadrant(priority: Priority, urgency: Urgency): Quadrant {
  const highImportance = priority === "P0" || priority === "P1";
  const highUrgency = urgency === "urgent" || urgency === "soon";
  if (highImportance && highUrgency) return "Q1";
  if (highImportance && !highUrgency) return "Q2";
  if (!highImportance && highUrgency) return "Q3";
  return "Q4";
}

export function compareTasks(a: TaskSummary, b: TaskSummary): number {
  const uDiff = URGENCY_WEIGHT[a.urgency] - URGENCY_WEIGHT[b.urgency];
  if (uDiff !== 0) return uDiff;

  const pDiff = PRIORITY_WEIGHT[a.priority] - PRIORITY_WEIGHT[b.priority];
  if (pDiff !== 0) return pDiff;

  if (a.sortOrder !== b.sortOrder) return a.sortOrder - b.sortOrder;

  if (a.createdAt < b.createdAt) return -1;
  if (a.createdAt > b.createdAt) return 1;
  return a.code.localeCompare(b.code);
}

export function compareArchivedTasks(a: TaskSummary, b: TaskSummary): number {
  const aTime = a.archivedAt ?? "";
  const bTime = b.archivedAt ?? "";
  if (aTime > bTime) return -1;
  if (aTime < bTime) return 1;
  return compareTasks(a, b);
}

export function safeJsonParse<T>(raw: string | null | undefined, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

export function asBucket(value: string): Bucket {
  return (BUCKETS as readonly string[]).includes(value)
    ? (value as Bucket)
    : "ready";
}

export function asPriority(value: string): Priority {
  return (PRIORITIES as readonly string[]).includes(value)
    ? (value as Priority)
    : "P2";
}

export function asUrgency(value: string): Urgency {
  return (URGENCIES as readonly string[]).includes(value)
    ? (value as Urgency)
    : "normal";
}

export function asTaskType(value: string): TaskType {
  return (TASK_TYPES as readonly string[]).includes(value)
    ? (value as TaskType)
    : "feature";
}

export interface TaskDepState {
  bucket: Bucket;
  archivedAt: string | null;
}

export function evaluateDependencies(
  dependsOn: readonly string[],
  stateByCode: ReadonlyMap<string, TaskDepState>,
): { isBlocked: boolean; cancelledDeps: string[] } {
  let isBlocked = false;
  const cancelledDeps: string[] = [];

  for (const depCode of dependsOn) {
    const normalized = depCode.trim().toUpperCase();
    const depState = stateByCode.get(normalized) ?? stateByCode.get(depCode);
    if (!depState) {
      isBlocked = true;
      continue;
    }
    if (depState.bucket === "done") {
      continue;
    }
    if (depState.archivedAt !== null) {
      cancelledDeps.push(depCode);
      continue;
    }
    isBlocked = true;
  }

  return { isBlocked, cancelledDeps };
}

export function buildTaskStateMap(
  rows: readonly Pick<TaskRow, "code" | "bucket" | "archivedAt">[],
): Map<string, TaskDepState> {
  const map = new Map<string, TaskDepState>();
  for (const row of rows) {
    map.set(row.code.trim().toUpperCase(), {
      bucket: asBucket(row.bucket),
      archivedAt: row.archivedAt ?? null,
    });
  }
  return map;
}

export function hydrateProject(
  row: ProjectRow,
  taskCount = 0,
  activeTaskCount = taskCount,
): Project {
  return {
    id: row.id,
    name: row.name,
    prefix: row.prefix,
    color: row.color,
    nextSeq: row.nextSeq,
    activeTaskCount,
    taskCount,
    createdAt: row.createdAt,
  };
}

export function hydrateTaskSummary(
  row: Omit<TaskRow, "detailMd">,
  stateByCode: ReadonlyMap<string, TaskDepState>,
): TaskSummary {
  const bucket = asBucket(row.bucket);
  const priority = asPriority(row.priority);
  const urgency = asUrgency(row.urgency);
  const type = asTaskType(row.type);
  const tags = dedupeStrings(safeJsonParse<string[]>(row.tagsJson, []));
  const dependsOn = dedupeStrings(safeJsonParse<string[]>(row.dependsOnJson, []));
  const externalRefs = safeJsonParse<ExternalRef[]>(row.externalRefsJson, []);
  const { isBlocked, cancelledDeps } = evaluateDependencies(dependsOn, stateByCode);

  return {
    id: row.id,
    code: row.code,
    projectId: row.projectId,
    title: row.title,
    bucket,
    type,
    priority,
    urgency,
    quadrant: deriveQuadrant(priority, urgency),
    sortOrder: row.sortOrder,
    epic: row.epic ?? null,
    tags,
    dependsOn,
    cancelledDeps,
    externalRefs,
    nextAction: row.nextAction,
    isBlocked,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    completedAt: row.completedAt ?? null,
    archivedAt: row.archivedAt ?? null,
  };
}

export function hydrateTask(
  row: TaskRow,
  stateByCode: ReadonlyMap<string, TaskDepState>,
): Task {
  return {
    ...hydrateTaskSummary(row, stateByCode),
    detailMd: row.detailMd,
  };
}

export function toTaskSummary(task: Task | TaskSummary): TaskSummary {
  const { detailMd: _ignored, ...summary } = task as Task;
  return summary;
}

export function hydrateNote(row: TaskNoteRow): TaskNote {
  return {
    id: row.id,
    taskCode: row.taskCode,
    content: row.content,
    createdAt: row.createdAt,
  };
}

export function hydrateView(row: SavedViewRow): SavedView {
  return {
    id: row.id,
    name: row.name,
    icon: row.icon,
    filters: safeJsonParse<SavedViewFilters>(row.filtersJson, {}),
    layout: row.layout,
    createdAt: row.createdAt,
  };
}

export function filterTasks<T extends TaskSummary>(
  tasks: readonly T[],
  filter: TaskFilter,
): T[] {
  const qLower = filter.q?.trim().toLowerCase() ?? "";
  const archivedMode = filter.archived ?? "exclude";
  const codeSet = filter.codes?.length
    ? new Set(filter.codes.map((code) => code.trim().toUpperCase()))
    : undefined;
  return tasks.filter((task) => {
    if (codeSet && !codeSet.has(task.code.trim().toUpperCase())) {
      return false;
    }
    if (archivedMode === "exclude" && task.archivedAt !== null) {
      return false;
    }
    if (archivedMode === "only" && task.archivedAt === null) {
      return false;
    }
    if (filter.projectId?.length && !filter.projectId.includes(task.projectId)) {
      return false;
    }
    if (filter.bucket?.length && !filter.bucket.includes(task.bucket)) {
      return false;
    }
    if (filter.type?.length && !filter.type.includes(task.type)) {
      return false;
    }
    if (filter.quadrant?.length && !filter.quadrant.includes(task.quadrant)) {
      return false;
    }
    if (filter.priority?.length && !filter.priority.includes(task.priority)) {
      return false;
    }
    if (filter.urgency?.length && !filter.urgency.includes(task.urgency)) {
      return false;
    }
    if (filter.epic?.length) {
      if (!task.epic || !filter.epic.includes(task.epic)) {
        return false;
      }
    }
    if (filter.tags?.length) {
      const hasAllTags = filter.tags.every((t) => task.tags.includes(t));
      if (!hasAllTags) return false;
    }
    if (filter.unblockedOnly && task.isBlocked) {
      return false;
    }
    if (filter.updatedSince) {
      const sinceMs = Date.parse(filter.updatedSince);
      if (Number.isFinite(sinceMs)) {
        const taskUpdatedMs = Date.parse(task.updatedAt);
        if (!Number.isFinite(taskUpdatedMs) || taskUpdatedMs < sinceMs) {
          return false;
        }
      } else if (task.updatedAt < filter.updatedSince) {
        return false;
      }
    }
    if (qLower) {
      const detailMd = "detailMd" in task ? (task as unknown as Task).detailMd : "";
      const haystack = [
        task.code,
        task.title,
        task.nextAction,
        detailMd,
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
}

export function computeTags(tasks: readonly TaskSummary[]): string[] {
  const set = new Set<string>();
  for (const task of tasks) {
    for (const tag of task.tags) {
      set.add(tag);
    }
  }
  return Array.from(set).sort((a, b) => a.localeCompare(b));
}

export function computeEpics(tasks: readonly TaskSummary[]): EpicSummary[] {
  const byName = new Map<string, { total: number; done: number; active: number }>();
  for (const task of tasks) {
    if (!task.epic) continue;
    // Incomplete archived tasks represent cancelled work and are excluded from epic totals.
    if (task.archivedAt !== null && task.bucket !== "done") {
      continue;
    }
    const entry = byName.get(task.epic) ?? { total: 0, done: 0, active: 0 };
    entry.total += 1;
    if (task.bucket === "done") {
      entry.done += 1;
    }
    if (task.archivedAt === null) {
      entry.active += 1;
    }
    byName.set(task.epic, entry);
  }
  return Array.from(byName.entries())
    .filter(([, stats]) => stats.active > 0)
    .map(([name, stats]) => ({ name, total: stats.total, done: stats.done }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

export function computeDigest(
  tasks: readonly TaskSummary[],
  updatedAt: string = new Date().toISOString(),
): Digest {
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
  const readyUnblocked: TaskSummary[] = [];

  for (const task of tasks) {
    counts[task.bucket] += 1;
    if (task.bucket !== "done") {
      quadrants[task.quadrant] += 1;
      if (task.isBlocked) {
        blockedCount += 1;
      }
    }
    if (task.bucket === "ready" && !task.isBlocked) {
      readyUnblocked.push(task);
    }
  }

  readyUnblocked.sort(compareTasks);

  return {
    total: tasks.length,
    counts,
    quadrants,
    recommended: readyUnblocked[0] ? toTaskSummary(readyUnblocked[0]) : null,
    blockedCount,
    updatedAt,
  };
}

export function formatTaskCode(prefix: string, seq: number): string {
  const cleanPrefix = prefix.trim().toUpperCase();
  const padded = String(seq).padStart(3, "0");
  return `${cleanPrefix}-${padded}`;
}

export function dedupeStrings(values: readonly string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of values) {
    const trimmed = raw.trim();
    if (!trimmed || seen.has(trimmed)) continue;
    seen.add(trimmed);
    out.push(trimmed);
  }
  return out;
}

export function applyTagPatch(
  existing: readonly string[],
  addTags: readonly string[] = [],
  removeTags: readonly string[] = [],
): string[] {
  const remove = new Set(removeTags.map((tag) => tag.trim()));
  const kept = dedupeStrings(existing).filter((tag) => !remove.has(tag));
  return dedupeStrings([...kept, ...addTags]);
}

export function applyDependsOnPatch(
  existing: readonly string[],
  taskCode: string,
  addDependsOn: readonly string[] = [],
  removeDependsOn: readonly string[] = [],
): string[] {
  const remove = new Set(removeDependsOn.map((dep) => dep.trim().toUpperCase()));
  const kept = dedupeStrings(existing).filter((dep) => !remove.has(dep.toUpperCase()));
  const seen = new Set([taskCode.trim().toUpperCase()]);
  const result: string[] = [];
  for (const item of [...kept, ...addDependsOn]) {
    const dep = item.trim();
    const key = dep.toUpperCase();
    if (!key || seen.has(key)) continue;
    seen.add(key);
    result.push(dep);
  }
  return result;
}

export function applyExternalRefsPatch(
  existing: readonly ExternalRef[],
  addRefs: readonly ExternalRef[] = [],
  removeRefs: readonly string[] = [],
): ExternalRef[] {
  const remove = new Set(removeRefs.map((value) => value.trim()));
  const kept = existing.filter((ref) => {
    const url = ref.url.trim();
    return !remove.has(ref.label.trim()) && (!url || !remove.has(url));
  });
  // A non-empty URL identifies a ref by itself. Label-only refs use a separate key.
  const key = (ref: ExternalRef) =>
    ref.url.trim() ? `url:${ref.url.trim()}` : `label:${ref.label.trim()}`;
  const seen = new Set(kept.map(key));
  for (const ref of addRefs) {
    const id = key(ref);
    if (seen.has(id)) continue;
    seen.add(id);
    kept.push(ref);
  }
  return kept;
}

export function parseCsvParam(value: string | undefined | null): string[] | undefined {
  if (!value) return undefined;
  const parts = value
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  return parts.length > 0 ? parts : undefined;
}

/**
 * Constant-time string comparison using Web Standards only (no node:crypto).
 */
export function timingSafeEqual(a: string, b: string): boolean {
  const encoder = new TextEncoder();
  const aBytes = encoder.encode(a);
  const bBytes = encoder.encode(b);
  const maxLen = Math.max(aBytes.length, bBytes.length);
  let diff = aBytes.length ^ bBytes.length;
  for (let i = 0; i < maxLen; i += 1) {
    const aByte = i < aBytes.length ? aBytes[i] : 0;
    const bByte = i < bBytes.length ? bBytes[i] : 0;
    diff |= aByte ^ bByte;
  }
  return diff === 0;
}

export function slugifyProjectId(name: string): string {
  const ascii = name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  if (ascii) return ascii.slice(0, 48);
  return `proj-${crypto.randomUUID().slice(0, 8)}`;
}

export function deriveProjectPrefix(name: string): string {
  const letters = name.replace(/[^a-zA-Z]/g, "").toUpperCase();
  if (letters.length > 0) {
    return letters.slice(0, 3);
  }
  return "PRJ";
}

export function disambiguateProjectPrefix(
  basePrefix: string,
  usedPrefixes: ReadonlySet<string>,
): string {
  const cleanBase = basePrefix.trim().toUpperCase() || "PRJ";
  if (!usedPrefixes.has(cleanBase)) {
    return cleanBase;
  }
  for (let suffix = 2; suffix < 10_000; suffix += 1) {
    const suffixStr = String(suffix);
    const candidate = `${cleanBase.slice(0, Math.max(1, 12 - suffixStr.length))}${suffixStr}`;
    if (!usedPrefixes.has(candidate)) {
      return candidate;
    }
  }
  return `P${crypto.randomUUID().slice(0, 7).toUpperCase()}`;
}
