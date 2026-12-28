import { BUCKETS, PRIORITIES, TASK_TYPES, URGENCIES } from "./constants";
import type { Project, Task } from "./types";
import { stripTaskDetail } from "./workspaceLogic";

export const WORKSPACE_CACHE_KEY = "wlp_workspace_cache_v1";
export const WORKSPACE_CACHE_VERSION = 1;

export interface WorkspaceCacheSnapshot {
  version: 1;
  savedAt: string;
  projects: Project[];
  allTasks: Task[];
  archivedCount: number;
}

const VALID_BUCKETS = new Set<string>(BUCKETS);
const VALID_PRIORITIES = new Set<string>(PRIORITIES);
const VALID_URGENCIES = new Set<string>(URGENCIES);
const VALID_TASK_TYPES = new Set<string>(TASK_TYPES);

function isValidProject(value: unknown): value is Project {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const obj = value as Record<string, unknown>;
  return typeof obj.id === "string" && typeof obj.name === "string";
}

function normalizeCachedTask(value: unknown): Task | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const obj = value as Record<string, unknown>;
  if (
    typeof obj.code !== "string" ||
    typeof obj.projectId !== "string" ||
    typeof obj.title !== "string" ||
    typeof obj.bucket !== "string" ||
    !VALID_BUCKETS.has(obj.bucket) ||
    typeof obj.priority !== "string" ||
    !VALID_PRIORITIES.has(obj.priority) ||
    typeof obj.urgency !== "string" ||
    !VALID_URGENCIES.has(obj.urgency) ||
    typeof obj.type !== "string" ||
    !VALID_TASK_TYPES.has(obj.type)
  ) {
    return null;
  }

  const rawTask = obj as unknown as Task;
  return stripTaskDetail({
    ...rawTask,
    tags: Array.isArray(rawTask.tags)
      ? rawTask.tags.filter((x): x is string => typeof x === "string")
      : [],
    dependsOn: Array.isArray(rawTask.dependsOn)
      ? rawTask.dependsOn.filter((x): x is string => typeof x === "string")
      : [],
    cancelledDeps: Array.isArray(rawTask.cancelledDeps)
      ? rawTask.cancelledDeps.filter((x): x is string => typeof x === "string")
      : [],
    externalRefs: Array.isArray(rawTask.externalRefs)
      ? rawTask.externalRefs
      : [],
    archivedAt: rawTask.archivedAt ?? null,
  });
}

export function readWorkspaceCache(): WorkspaceCacheSnapshot | null {
  if (typeof localStorage === "undefined") return null;
  try {
    const raw = localStorage.getItem(WORKSPACE_CACHE_KEY);
    if (!raw) return null;
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      clearWorkspaceCache();
      return null;
    }
    const obj = parsed as Record<string, unknown>;
    if (
      obj.version !== WORKSPACE_CACHE_VERSION ||
      typeof obj.savedAt !== "string" ||
      !Array.isArray(obj.projects) ||
      !Array.isArray(obj.allTasks) ||
      typeof obj.archivedCount !== "number" ||
      !Number.isFinite(obj.archivedCount) ||
      obj.archivedCount < 0
    ) {
      clearWorkspaceCache();
      return null;
    }

    const projects: Project[] = [];
    for (const item of obj.projects) {
      if (!isValidProject(item)) {
        clearWorkspaceCache();
        return null;
      }
      projects.push(item);
    }

    const allTasks: Task[] = [];
    for (const item of obj.allTasks) {
      const normalized = normalizeCachedTask(item);
      if (!normalized) {
        clearWorkspaceCache();
        return null;
      }
      allTasks.push(normalized);
    }

    return {
      version: 1,
      savedAt: obj.savedAt,
      projects,
      allTasks,
      archivedCount: Math.floor(obj.archivedCount),
    };
  } catch {
    clearWorkspaceCache();
    return null;
  }
}

export function writeWorkspaceCache(snapshot: {
  projects: readonly Project[];
  allTasks: readonly Task[];
  archivedCount: number;
}): void {
  if (typeof localStorage === "undefined") return;
  try {
    const payload: WorkspaceCacheSnapshot = {
      version: WORKSPACE_CACHE_VERSION,
      savedAt: new Date().toISOString(),
      projects: [...snapshot.projects],
      allTasks: snapshot.allTasks.map(stripTaskDetail),
      archivedCount: Math.max(0, Math.floor(snapshot.archivedCount)),
    };
    localStorage.setItem(WORKSPACE_CACHE_KEY, JSON.stringify(payload));
  } catch {
    // Ignore quota / private-mode / storage-disabled errors
  }
}

export function clearWorkspaceCache(): void {
  if (typeof localStorage === "undefined") return;
  try {
    localStorage.removeItem(WORKSPACE_CACHE_KEY);
  } catch {
    // Ignore storage errors
  }
}
