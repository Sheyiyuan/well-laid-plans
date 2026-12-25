import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useToast } from "@/components/ui/toast";
import {
  api,
  getErrorMessage,
  isAbortError,
  isConflictError,
  isUnauthorizedError,
} from "@/lib/api";
import { BUCKETS, computeQuadrant } from "@/lib/constants";
import { t as translateCurrent, useI18n } from "@/lib/i18n";
import type {
  Bucket,
  CreateTaskInput,
  Digest,
  EpicInfo,
  FilterState,
  Project,
  Task,
  UpdateTaskInput,
  ViewMode,
} from "@/lib/types";

const VIEW_STORAGE_KEY = "wlp_view";

const EMPTY_FILTERS: FilterState = {
  tags: [],
};

const VALID_BUCKETS = new Set<string>(BUCKETS);

function readStoredViewMode(): ViewMode {
  try {
    const stored = localStorage.getItem(VIEW_STORAGE_KEY);
    if (stored === "table" || stored === "matrix") return stored;
  } catch {
    // ignore storage errors
  }
  return "matrix";
}

interface ParsedUrlState {
  viewMode: ViewMode;
  filters: FilterState;
  taskCode: string | null;
}

function parseWorkspaceUrl(
  search: string,
  fallbackViewMode: ViewMode
): ParsedUrlState {
  const params = new URLSearchParams(search);

  const rawView = params.get("view");
  const viewMode: ViewMode =
    rawView === "matrix" || rawView === "table"
      ? rawView
      : fallbackViewMode;

  const projectId = params.get("project")?.trim() || undefined;
  const rawBucket = params.get("bucket")?.trim();
  const bucket =
    rawBucket && VALID_BUCKETS.has(rawBucket)
      ? (rawBucket as Bucket)
      : undefined;

  const rawTag = params.get("tag") ?? "";
  const tags = rawTag
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);

  const epic = params.get("epic")?.trim() || undefined;
  const q = params.get("q") ?? undefined;
  const taskCode = params.get("task")?.trim().toUpperCase() || null;

  return {
    viewMode,
    filters: {
      ...(projectId ? { projectId } : {}),
      ...(bucket ? { bucket } : {}),
      tags,
      ...(epic ? { epic } : {}),
      ...(q ? { q } : {}),
    },
    taskCode,
  };
}

function buildWorkspaceSearch(
  viewMode: ViewMode,
  filters: FilterState,
  taskCode: string | null
): string {
  const params = new URLSearchParams();
  if (viewMode === "table") {
    params.set("view", "table");
  }
  if (filters.projectId) params.set("project", filters.projectId);
  if (filters.bucket) params.set("bucket", filters.bucket);
  if (filters.tags.length > 0) params.set("tag", filters.tags.join(","));
  if (filters.epic) params.set("epic", filters.epic);
  if (filters.q?.trim()) params.set("q", filters.q.trim());
  if (taskCode) params.set("task", taskCode);
  const qs = params.toString();
  return qs ? `?${qs}` : "";
}

function buildWorkspaceUrl(
  viewMode: ViewMode,
  filters: FilterState,
  taskCode: string | null
): string {
  const search = buildWorkspaceSearch(viewMode, filters, taskCode);
  return `${window.location.pathname}${search}${window.location.hash}`;
}

export function useWorkspace(isAuthorized: boolean) {
  const toast = useToast();
  const { locale } = useI18n();

  const initialUrlState = useMemo(
    () =>
      typeof window !== "undefined"
        ? parseWorkspaceUrl(window.location.search, readStoredViewMode())
        : { viewMode: "matrix" as ViewMode, filters: EMPTY_FILTERS, taskCode: null },
    []
  );

  const [projects, setProjects] = useState<Project[]>([]);
  const [tasks, setTasks] = useState<Task[]>([]);
  const [allTasksIndex, setAllTasksIndex] = useState<Task[]>([]);
  const [archivedCount, setArchivedCount] = useState(0);
  const [globalCounts, setGlobalCounts] = useState<{
    total: number;
    byProject: Record<string, number>;
  }>({ total: 0, byProject: {} });
  const [archiveRefreshSignal, setArchiveRefreshSignal] = useState(0);
  const [rawTags, setRawTags] = useState<
    Array<string | { name: string; count: number }>
  >([]);
  const [rawEpics, setRawEpics] = useState<Array<string | EpicInfo>>([]);
  const [digest, setDigest] = useState<Digest | null>(null);

  const [viewMode, setViewMode] = useState<ViewMode>(initialUrlState.viewMode);
  const [groupByEpic, setGroupByEpic] = useState(false);
  const [filters, setFilters] = useState<FilterState>(initialUrlState.filters);
  const [selectedTaskCode, setSelectedTaskCode] = useState<string | null>(
    initialUrlState.taskCode
  );
  const [selectedTaskSeed, setSelectedTaskSeed] = useState<Task | null>(null);
  const [loading, setLoading] = useState(true);

  const tasksAbortRef = useRef<AbortController | null>(null);
  const tasksSeqRef = useRef(0);
  const indexSeqRef = useRef(0);
  const allTasksRef = useRef<Task[]>([]);
  allTasksRef.current = allTasksIndex.length > 0 ? allTasksIndex : tasks;

  // Keep refs to current URL state for synchronous pushState calls
  const viewModeRef = useRef(viewMode);
  viewModeRef.current = viewMode;
  const filtersRef = useRef(filters);
  filtersRef.current = filters;
  const selectedTaskCodeRef = useRef(selectedTaskCode);
  selectedTaskCodeRef.current = selectedTaskCode;

  const isFiltered = Boolean(
    filters.projectId ||
      filters.bucket ||
      filters.tags.length > 0 ||
      filters.epic ||
      filters.q?.trim()
  );
  const isFilteredRef = useRef(isFiltered);
  isFilteredRef.current = isFiltered;

  // Sync viewMode & filters to URL silently via replaceState
  useEffect(() => {
    if (!isAuthorized || typeof window === "undefined") return;
    const nextUrl = buildWorkspaceUrl(
      viewMode,
      filters,
      selectedTaskCodeRef.current
    );
    const currentUrl = `${window.location.pathname}${window.location.search}${window.location.hash}`;
    if (nextUrl !== currentUrl) {
      window.history.replaceState(window.history.state, "", nextUrl);
    }
  }, [isAuthorized, viewMode, filters]);

  // Listen to browser Back/Forward (popstate)
  useEffect(() => {
    if (typeof window === "undefined") return;
    function handlePopState() {
      const parsed = parseWorkspaceUrl(window.location.search, "matrix");
      setViewMode(parsed.viewMode);
      setFilters(parsed.filters);
      setSelectedTaskCode(parsed.taskCode);
      if (parsed.taskCode) {
        const found =
          allTasksRef.current.find(
            (item) =>
              item.code.toUpperCase() === parsed.taskCode?.toUpperCase()
          ) ?? null;
        setSelectedTaskSeed(found);
      } else {
        setSelectedTaskSeed(null);
      }
    }
    window.addEventListener("popstate", handlePopState);
    return () => window.removeEventListener("popstate", handlePopState);
  }, []);

  const changeViewMode = useCallback((mode: ViewMode) => {
    setViewMode(mode);
    try {
      localStorage.setItem(VIEW_STORAGE_KEY, mode);
    } catch {
      // ignore storage errors
    }
  }, []);

  const openTask = useCallback((task: Task) => {
    setSelectedTaskSeed(task);
    setSelectedTaskCode(task.code);
    if (typeof window !== "undefined") {
      const nextUrl = buildWorkspaceUrl(
        viewModeRef.current,
        filtersRef.current,
        task.code
      );
      const currentUrl = `${window.location.pathname}${window.location.search}${window.location.hash}`;
      if (nextUrl !== currentUrl) {
        window.history.pushState({ wlpTask: task.code }, "", nextUrl);
      }
    }
  }, []);

  const closeTask = useCallback(() => {
    setSelectedTaskCode(null);
    setSelectedTaskSeed(null);
    if (typeof window !== "undefined") {
      const nextUrl = buildWorkspaceUrl(
        viewModeRef.current,
        filtersRef.current,
        null
      );
      const currentUrl = `${window.location.pathname}${window.location.search}${window.location.hash}`;
      if (nextUrl !== currentUrl) {
        window.history.pushState({ wlpTask: null }, "", nextUrl);
      }
    }
  }, []);

  const loadProjects = useCallback(async () => {
    try {
      const fetchedProjects = await api.getProjects();
      setProjects(fetchedProjects);
    } catch (err) {
      if (!isUnauthorizedError(err)) {
        toast.error(
          getErrorMessage(err, translateCurrent("workspace.loadProjectsError"))
        );
      }
    }
  }, [toast]);

  const loadArchivedCount = useCallback(async () => {
    try {
      const count = await api.getArchivedCount();
      setArchivedCount(count);
    } catch (err) {
      if (!isUnauthorizedError(err) && !isAbortError(err)) {
        toast.error(
          getErrorMessage(
            err,
            translateCurrent("workspace.loadArchivedCountError")
          )
        );
      }
    }
  }, [toast]);

  const loadAllTasksIndex = useCallback(async () => {
    const seq = ++indexSeqRef.current;
    try {
      const res = await api.getTasks({}, { compact: true });
      if (seq !== indexSeqRef.current) return;
      setAllTasksIndex(res.tasks);
      const byProject: Record<string, number> = {};
      for (const item of res.tasks) {
        byProject[item.projectId] = (byProject[item.projectId] ?? 0) + 1;
      }
      setGlobalCounts({ total: res.tasks.length, byProject });
    } catch (err) {
      if (!isUnauthorizedError(err) && !isAbortError(err)) {
        // Silent fallback: visible tasks list still works
      }
    }
  }, []);

  const loadTasksAndDigest = useCallback(
    async (currentFilters: FilterState) => {
      tasksAbortRef.current?.abort();
      const controller = new AbortController();
      tasksAbortRef.current = controller;
      const seq = ++tasksSeqRef.current;

      try {
        const [tasksRes, digestRes] = await Promise.all([
          api.getTasks(currentFilters, {
            compact: true,
            signal: controller.signal,
          }),
          api.getDigest(
            {
              projectId: currentFilters.projectId,
              tags: currentFilters.tags,
              epic: currentFilters.epic,
              q: currentFilters.q,
            },
            controller.signal
          ),
        ]);
        if (seq !== tasksSeqRef.current) return;

        setTasks(tasksRes.tasks);
        setRawTags(tasksRes.tags);
        setRawEpics(tasksRes.epics);
        setDigest(digestRes);

        const isUnfiltered =
          !currentFilters.projectId &&
          !currentFilters.bucket &&
          currentFilters.tags.length === 0 &&
          !currentFilters.epic &&
          !currentFilters.q?.trim();
        if (isUnfiltered) {
          indexSeqRef.current += 1;
          setAllTasksIndex(tasksRes.tasks);
          const byProject: Record<string, number> = {};
          for (const item of tasksRes.tasks) {
            byProject[item.projectId] = (byProject[item.projectId] ?? 0) + 1;
          }
          setGlobalCounts({ total: tasksRes.tasks.length, byProject });
        }
      } catch (err) {
        if (seq !== tasksSeqRef.current || isAbortError(err)) {
          return;
        }
        if (!isUnauthorizedError(err)) {
          toast.error(
            getErrorMessage(err, translateCurrent("workspace.loadTasksError"))
          );
        }
      } finally {
        if (seq === tasksSeqRef.current) {
          setLoading(false);
        }
      }
    },
    [toast]
  );

  const refreshAll = useCallback(() => {
    void loadProjects();
    void loadTasksAndDigest(filtersRef.current);
    void loadArchivedCount();
    if (isFilteredRef.current) {
      void loadAllTasksIndex();
    }
    setArchiveRefreshSignal((n) => n + 1);
  }, [loadProjects, loadTasksAndDigest, loadArchivedCount, loadAllTasksIndex]);

  useEffect(() => {
    if (!isAuthorized) return;
    void loadProjects();
    void loadArchivedCount();
    if (isFilteredRef.current) {
      void loadAllTasksIndex();
    }
  }, [isAuthorized, loadProjects, loadArchivedCount, loadAllTasksIndex]);

  useEffect(() => {
    if (!isAuthorized) return;
    const timer = window.setTimeout(
      () => {
        void loadTasksAndDigest(filters);
      },
      filters.q ? 160 : 0
    );
    return () => {
      window.clearTimeout(timer);
      tasksAbortRef.current?.abort();
    };
  }, [isAuthorized, filters, loadTasksAndDigest]);

  const projectsById = useMemo(() => {
    const map: Record<string, Project> = {};
    for (const p of projects) {
      map[p.id] = p;
    }
    return map;
  }, [projects]);

  const sidebarTotalTaskCount = useMemo(() => {
    const hasActiveCounts =
      projects.length > 0 &&
      projects.every((p) => typeof p.activeTaskCount === "number");
    if (hasActiveCounts) {
      return projects.reduce((sum, p) => sum + (p.activeTaskCount ?? 0), 0);
    }
    return globalCounts.total || digest?.total || tasks.length;
  }, [projects, globalCounts.total, digest?.total, tasks.length]);

  const visibleTasks = useMemo(() => {
    if (filters.tags.length <= 1) return tasks;
    return tasks.filter((item) =>
      filters.tags.every((tag) => item.tags.includes(tag))
    );
  }, [tasks, filters.tags]);

  const availableTags = useMemo(() => {
    const countMap = new Map<string, number>();
    for (const item of tasks) {
      for (const tag of item.tags) {
        countMap.set(tag, (countMap.get(tag) ?? 0) + 1);
      }
    }
    for (const item of rawTags) {
      if (typeof item === "string") {
        if (!countMap.has(item)) {
          countMap.set(item, 0);
        }
      } else if (item && typeof item.name === "string") {
        if (!countMap.has(item.name)) {
          countMap.set(item.name, item.count);
        }
      }
    }
    return Array.from(countMap.entries())
      .map(([name, count]) => ({ name, count }))
      .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name, locale));
  }, [rawTags, tasks, locale]);

  const availableEpics = useMemo<EpicInfo[]>(() => {
    const map = new Map<string, EpicInfo>();
    let hasStructuredEpics = false;
    for (const item of rawEpics) {
      if (typeof item === "string") {
        if (!map.has(item)) map.set(item, { name: item, total: 0, done: 0 });
      } else if (item && typeof item.name === "string") {
        hasStructuredEpics = true;
        map.set(item.name, item);
      }
    }

    if (!hasStructuredEpics) {
      const stats = new Map<string, { total: number; done: number }>();
      for (const item of tasks) {
        const epicName = item.epic?.trim();
        if (!epicName) continue;
        const curr = stats.get(epicName) ?? { total: 0, done: 0 };
        curr.total += 1;
        if (item.bucket === "done") curr.done += 1;
        stats.set(epicName, curr);
      }
      for (const [name, st] of stats.entries()) {
        map.set(name, { name, total: st.total, done: st.done });
      }
    }

    return Array.from(map.values()).sort((a, b) =>
      a.name.localeCompare(b.name, locale)
    );
  }, [rawEpics, tasks, locale]);

  const hasActiveFilters = useMemo(() => {
    return Boolean(
      filters.bucket ||
        filters.tags.length > 0 ||
        filters.epic ||
        filters.q?.trim()
    );
  }, [filters]);

  const selectProject = useCallback((projectId?: string) => {
    setFilters((prev) => ({ ...prev, projectId }));
  }, []);

  const toggleBucket = useCallback((bucket: Bucket) => {
    setFilters((prev) => ({
      ...prev,
      bucket: prev.bucket === bucket ? undefined : bucket,
    }));
  }, []);

  const toggleTag = useCallback((tag: string) => {
    setFilters((prev) => {
      const exists = prev.tags.includes(tag);
      return {
        ...prev,
        tags: exists ? prev.tags.filter((item) => item !== tag) : [...prev.tags, tag],
      };
    });
  }, []);

  const toggleEpic = useCallback((epic: string) => {
    setFilters((prev) => ({
      ...prev,
      epic: prev.epic === epic ? undefined : epic,
    }));
  }, []);

  const setSearchQuery = useCallback((q: string) => {
    setFilters((prev) => ({ ...prev, q }));
  }, []);

  const clearFilters = useCallback(() => {
    setFilters((prev) => ({
      ...EMPTY_FILTERS,
      projectId: prev.projectId,
    }));
  }, []);

  const createProject = useCallback(
    async (input: { name: string; color: string; prefix?: string }) => {
      const created = await api.createProject(input);
      setProjects((prev) => [...prev, created]);
      selectProject(created.id);
    },
    [selectProject]
  );

  const deleteProject = useCallback(
    async (project: Project) => {
      const prevProjects = projects;
      setProjects((prev) => prev.filter((p) => p.id !== project.id));
      if (filtersRef.current.projectId === project.id) {
        selectProject(undefined);
      }
      try {
        await api.deleteProject(project.id);
        refreshAll();
      } catch (err) {
        setProjects(prevProjects);
        if (!isUnauthorizedError(err)) {
          toast.error(
            getErrorMessage(
              err,
              translateCurrent("workspace.deleteProjectError")
            )
          );
        }
        void loadProjects();
      }
    },
    [projects, selectProject, refreshAll, toast, loadProjects]
  );

  const createTask = useCallback(
    async (input: CreateTaskInput) => {
      const created = await api.createTask(input);
      setTasks((prev) => [created, ...prev]);
      setAllTasksIndex((prev) => [created, ...prev]);
      void loadTasksAndDigest(filtersRef.current);
      void loadProjects();
      if (isFilteredRef.current) {
        void loadAllTasksIndex();
      }
    },
    [loadTasksAndDigest, loadProjects, loadAllTasksIndex]
  );

  const patchTask = useCallback(
    async (
      code: string,
      patch: UpdateTaskInput,
      opts?: { rethrowConflict?: boolean }
    ): Promise<Task | null> => {
      const { expectedUpdatedAt: _ignored, ...optimisticPatch } = patch;
      const applyOptimistic = (list: Task[]) =>
        list.map((item) => {
          if (item.code !== code) return item;
          const nextPriority = optimisticPatch.priority ?? item.priority;
          const nextUrgency = optimisticPatch.urgency ?? item.urgency;
          return {
            ...item,
            ...optimisticPatch,
            quadrant: computeQuadrant(nextPriority, nextUrgency),
          };
        });
      setTasks(applyOptimistic);
      setAllTasksIndex(applyOptimistic);

      try {
        const updated = await api.updateTask(code, patch);
        setTasks((prev) =>
          prev.map((item) => (item.code === code ? updated : item))
        );
        setAllTasksIndex((prev) =>
          prev.map((item) => (item.code === code ? updated : item))
        );
        void loadTasksAndDigest(filtersRef.current);
        if (isFilteredRef.current) {
          void loadAllTasksIndex();
        }
        if (patch.projectId !== undefined) {
          void loadProjects();
        }
        return updated;
      } catch (err) {
        if (isConflictError(err)) {
          const serverTask = err.details?.currentTask as Task | undefined;
          if (serverTask && serverTask.code === code) {
            setTasks((prev) =>
              prev.map((item) => (item.code === code ? serverTask : item))
            );
            setAllTasksIndex((prev) =>
              prev.map((item) => (item.code === code ? serverTask : item))
            );
          } else {
            void loadTasksAndDigest(filtersRef.current);
            if (isFilteredRef.current) {
              void loadAllTasksIndex();
            }
          }
          if (opts?.rethrowConflict) {
            throw err;
          }
          toast.error(translateCurrent("workspace.conflictToast"));
          return null;
        }
        if (!isUnauthorizedError(err)) {
          toast.error(
            getErrorMessage(err, translateCurrent("workspace.saveTaskError"))
          );
        }
        void loadTasksAndDigest(filtersRef.current);
        if (isFilteredRef.current) {
          void loadAllTasksIndex();
        }
        return null;
      }
    },
    [loadAllTasksIndex, loadProjects, loadTasksAndDigest, toast]
  );

  const syncTaskUpdatedAt = useCallback((code: string, updatedAt: string) => {
    const upper = code.toUpperCase();
    const apply = (list: Task[]) =>
      list.map((item) =>
        item.code.toUpperCase() === upper ? { ...item, updatedAt } : item
      );
    setTasks(apply);
    setAllTasksIndex(apply);
  }, []);

  const archiveTask = useCallback(
    async (code: string, archived: boolean): Promise<Task | null> => {
      if (archived) {
        setTasks((prev) => prev.filter((item) => item.code !== code));
      }
      try {
        const updated = await api.updateTask(code, { archived });
        return updated;
      } catch (err) {
        if (!isUnauthorizedError(err)) {
          toast.error(
            getErrorMessage(
              err,
              archived
                ? translateCurrent("workspace.archiveTaskError")
                : translateCurrent("workspace.restoreTaskError")
            )
          );
        }
        return null;
      } finally {
        refreshAll();
      }
    },
    [refreshAll, toast]
  );

  const deleteTask = useCallback(
    async (code: string): Promise<boolean> => {
      setTasks((prev) => prev.filter((item) => item.code !== code));
      try {
        await api.deleteTask(code);
        return true;
      } catch (err) {
        if (!isUnauthorizedError(err)) {
          toast.error(
            getErrorMessage(err, translateCurrent("workspace.deleteTaskError"))
          );
        }
        return false;
      } finally {
        refreshAll();
      }
    },
    [refreshAll, toast]
  );

  const resetForLogout = useCallback(() => {
    selectedTaskCodeRef.current = null;
    setSelectedTaskCode(null);
    setSelectedTaskSeed(null);
    setFilters(EMPTY_FILTERS);
    setProjects([]);
    setTasks([]);
    setAllTasksIndex([]);
    setArchivedCount(0);
    setGlobalCounts({ total: 0, byProject: {} });
    setDigest(null);
    setLoading(true);
    if (typeof window !== "undefined") {
      const cleanUrl = `${window.location.pathname}${window.location.hash}`;
      const currentUrl = `${window.location.pathname}${window.location.search}${window.location.hash}`;
      if (cleanUrl !== currentUrl) {
        window.history.replaceState(null, "", cleanUrl);
      }
    }
  }, []);

  return {
    projects,
    projectsById,
    tasks,
    visibleTasks,
    allTasks: allTasksIndex.length > 0 ? allTasksIndex : tasks,
    archivedCount,
    projectCounts: globalCounts.byProject,
    sidebarTotalTaskCount,
    archiveRefreshSignal,
    availableTags,
    availableEpics,
    digest,
    loading,
    setLoading,

    viewMode,
    changeViewMode,
    groupByEpic,
    toggleGroupByEpic: useCallback(() => setGroupByEpic((v) => !v), []),
    filters,
    hasActiveFilters,
    selectProject,
    toggleBucket,
    toggleTag,
    toggleEpic,
    setSearchQuery,
    clearFilters,

    selectedTaskCode,
    selectedTaskSeed,
    openTask,
    closeTask,

    refreshAll,
    createProject,
    deleteProject,
    createTask,
    patchTask,
    syncTaskUpdatedAt,
    archiveTask,
    deleteTask,
    resetForLogout,
  };
}
