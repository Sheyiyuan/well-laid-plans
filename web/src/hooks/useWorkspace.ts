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
  FilterState,
  Project,
  Task,
  UpdateTaskInput,
  ViewMode,
} from "@/lib/types";
import {
  clearWorkspaceCache,
  readWorkspaceCache,
  writeWorkspaceCache,
} from "@/lib/workspaceCache";
import {
  applyProjectCounts,
  computeActiveUpdatedChecksum,
  deriveAvailableEpics,
  deriveAvailableTags,
  deriveDigest,
  deriveProjectCounts,
  filterWorkspaceTasks,
  getMaxUpdatedAt,
  recomputeTaskDependencies,
  stripTaskDetail,
  type LocalDepState,
} from "@/lib/workspaceLogic";

const VIEW_STORAGE_KEY = "wlp_view";
const FOCUS_REVALIDATE_THROTTLE_MS = 4_000;
const POLL_INTERVAL_MS = 30_000;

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

export interface RefreshOptions {
  manual?: boolean;
  silent?: boolean;
  bumpArchive?: boolean;
}

export function useWorkspace(isAuthorized: boolean) {
  const toast = useToast();
  const { locale } = useI18n();

  const initialUrlState = useMemo(
    () =>
      typeof window !== "undefined"
        ? parseWorkspaceUrl(window.location.search, readStoredViewMode())
        : {
            viewMode: "matrix" as ViewMode,
            filters: EMPTY_FILTERS,
            taskCode: null,
          },
    []
  );

  // Authoritative single-source workspace snapshot
  const [rawProjects, setRawProjects] = useState<Project[]>([]);
  const [allTasks, setAllTasks] = useState<Task[]>([]);
  const [archivedCount, setArchivedCount] = useState(0);
  const [archiveRefreshSignal, setArchiveRefreshSignal] = useState(0);

  const [viewMode, setViewMode] = useState<ViewMode>(initialUrlState.viewMode);
  const [groupByEpic, setGroupByEpic] = useState(false);
  const [filters, setFilters] = useState<FilterState>(initialUrlState.filters);
  const [selectedTaskCode, setSelectedTaskCode] = useState<string | null>(
    initialUrlState.taskCode
  );
  const [selectedTaskSeed, setSelectedTaskSeed] = useState<Task | null>(null);
  const [loading, setLoading] = useState(true);
  const [syncing, setSyncing] = useState(false);

  // Refs for synchronous access, coalescing, and logout/401 race protection
  const isAuthorizedRef = useRef(isAuthorized);
  isAuthorizedRef.current = isAuthorized;

  const rawProjectsRef = useRef<Project[]>(rawProjects);
  rawProjectsRef.current = rawProjects;
  const allTasksRef = useRef<Task[]>(allTasks);
  allTasksRef.current = allTasks;
  const archivedCountRef = useRef<number>(archivedCount);
  archivedCountRef.current = archivedCount;

  const viewModeRef = useRef(viewMode);
  viewModeRef.current = viewMode;
  const filtersRef = useRef(filters);
  filtersRef.current = filters;
  const selectedTaskCodeRef = useRef(selectedTaskCode);
  selectedTaskCodeRef.current = selectedTaskCode;

  const syncEpochRef = useRef(0);
  const syncAbortRef = useRef<AbortController | null>(null);
  const syncInFlightRef = useRef<Promise<void> | null>(null);
  const syncPendingRef = useRef<{
    silent: boolean;
    manual: boolean;
    bumpArchive: boolean;
  } | null>(null);
  const probeInFlightRef = useRef<Promise<void> | null>(null);
  const lastRevisionRef = useRef<string | null>(null);
  const lastRevalidateAtRef = useRef(0);

  const persistSnapshot = useCallback(
    (nextProjects: Project[], nextTasks: Task[], nextArchived: number) => {
      if (!isAuthorizedRef.current) return;
      writeWorkspaceCache({
        projects: nextProjects,
        allTasks: nextTasks,
        archivedCount: nextArchived,
      });
    },
    []
  );

  const commitAllTasks = useCallback(
    (updater: (prev: Task[]) => Task[]) => {
      const next = updater(allTasksRef.current);
      allTasksRef.current = next;
      setAllTasks(next);
      persistSnapshot(rawProjectsRef.current, next, archivedCountRef.current);
      return next;
    },
    [persistSnapshot]
  );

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

  const syncWorkspace = useCallback(
    (opts?: RefreshOptions): Promise<void> => {
      if (!isAuthorizedRef.current) return Promise.resolve();

      const manual = Boolean(opts?.manual);
      const silent = manual ? false : Boolean(opts?.silent);
      const bumpArchive = manual || Boolean(opts?.bumpArchive);

      if (syncInFlightRef.current) {
        const prev = syncPendingRef.current;
        syncPendingRef.current = {
          silent: (prev?.silent ?? true) && silent,
          manual: (prev?.manual ?? false) || manual,
          bumpArchive: (prev?.bumpArchive ?? false) || bumpArchive,
        };
        return syncInFlightRef.current;
      }

      const epoch = syncEpochRef.current;
      const controller = new AbortController();
      syncAbortRef.current = controller;
      lastRevalidateAtRef.current = Date.now();
      setSyncing(true);

      const promise = (async () => {
        try {
          const [fetchedProjects, tasksRes, probeRes] = await Promise.all([
            api.getProjects(controller.signal),
            api.getTasks({}, { compact: true, signal: controller.signal }),
            api.getSyncProbe(controller.signal).catch((err) => {
              if (isUnauthorizedError(err) || isAbortError(err)) throw err;
              return null;
            }),
          ]);

          let nextArchivedCount =
            probeRes && probeRes.archivedCount >= 0
              ? probeRes.archivedCount
              : -1;
          if (nextArchivedCount < 0) {
            nextArchivedCount = await api.getArchivedCount(controller.signal);
          }

          if (epoch !== syncEpochRef.current || !isAuthorizedRef.current) {
            return;
          }

          const compactTasks = tasksRes.tasks.map(stripTaskDetail);
          rawProjectsRef.current = fetchedProjects;
          allTasksRef.current = compactTasks;
          archivedCountRef.current = nextArchivedCount;

          setRawProjects(fetchedProjects);
          setAllTasks(compactTasks);
          setArchivedCount(nextArchivedCount);
          setLoading(false);

          persistSnapshot(fetchedProjects, compactTasks, nextArchivedCount);

          const checksumMatches =
            !probeRes?.activeUpdatedChecksum ||
            computeActiveUpdatedChecksum(compactTasks) ===
              probeRes.activeUpdatedChecksum;

          if (
            probeRes &&
            probeRes.revision &&
            probeRes.projectCount === fetchedProjects.length &&
            probeRes.activeTaskCount === compactTasks.length &&
            getMaxUpdatedAt(compactTasks) >= probeRes.maxActiveTaskUpdatedAt &&
            checksumMatches
          ) {
            lastRevisionRef.current = probeRes.revision;
          } else {
            lastRevisionRef.current = null;
          }

          if (bumpArchive) {
            setArchiveRefreshSignal((n) => n + 1);
          }
        } catch (err) {
          if (
            epoch !== syncEpochRef.current ||
            !isAuthorizedRef.current ||
            isAbortError(err)
          ) {
            return;
          }
          if (!isUnauthorizedError(err) && !silent) {
            toast.error(
              getErrorMessage(err, translateCurrent("workspace.loadTasksError"))
            );
          }
        } finally {
          if (syncAbortRef.current === controller) {
            syncAbortRef.current = null;
          }
          syncInFlightRef.current = null;
          lastRevalidateAtRef.current = Date.now();

          if (epoch === syncEpochRef.current && isAuthorizedRef.current) {
            setLoading(false);
            setSyncing(false);

            const pending = syncPendingRef.current;
            syncPendingRef.current = null;
            if (pending) {
              void syncWorkspace(pending);
            }
          }
        }
      })();

      syncInFlightRef.current = promise;
      return promise;
    },
    [persistSnapshot, toast]
  );

  const probeAndSyncIfChanged = useCallback(
    (opts?: { reconcileLocal?: boolean }): Promise<void> => {
      if (!isAuthorizedRef.current) return Promise.resolve();
      if (typeof navigator !== "undefined" && navigator.onLine === false) {
        return Promise.resolve();
      }
      if (syncInFlightRef.current || probeInFlightRef.current) {
        return probeInFlightRef.current ?? syncInFlightRef.current ?? Promise.resolve();
      }

      const epoch = syncEpochRef.current;
      lastRevalidateAtRef.current = Date.now();

      const promise = (async () => {
        try {
          const probe = await api.getSyncProbe();
          if (epoch !== syncEpochRef.current || !isAuthorizedRef.current) {
            return;
          }

          if (!probe.revision) {
            await syncWorkspace({ silent: true, bumpArchive: true });
            return;
          }

          if (
            lastRevisionRef.current !== null &&
            probe.revision === lastRevisionRef.current
          ) {
            return;
          }

          if (
            opts?.reconcileLocal &&
            Boolean(probe.activeUpdatedChecksum) &&
            probe.projectCount === rawProjectsRef.current.length &&
            probe.activeTaskCount === allTasksRef.current.length &&
            getMaxUpdatedAt(allTasksRef.current) >=
              probe.maxActiveTaskUpdatedAt &&
            computeActiveUpdatedChecksum(allTasksRef.current) ===
              probe.activeUpdatedChecksum
          ) {
            lastRevisionRef.current = probe.revision;
            if (
              probe.archivedCount >= 0 &&
              probe.archivedCount !== archivedCountRef.current
            ) {
              archivedCountRef.current = probe.archivedCount;
              setArchivedCount(probe.archivedCount);
              persistSnapshot(
                rawProjectsRef.current,
                allTasksRef.current,
                probe.archivedCount
              );
            }
            return;
          }

          await syncWorkspace({ silent: true, bumpArchive: true });
        } catch (err) {
          if (isUnauthorizedError(err) || isAbortError(err)) {
            return;
          }
          // Silent background probe failure; next focus/poll retries naturally.
        } finally {
          probeInFlightRef.current = null;
          lastRevalidateAtRef.current = Date.now();
        }
      })();

      probeInFlightRef.current = promise;
      return promise;
    },
    [persistSnapshot, syncWorkspace]
  );

  const refreshAll = useCallback(
    (opts?: RefreshOptions) => {
      const normalizedOpts =
        opts && typeof opts === "object"
          ? opts
          : { silent: false, bumpArchive: true };
      void syncWorkspace({
        manual: normalizedOpts.manual,
        silent: normalizedOpts.manual ? false : (normalizedOpts.silent ?? false),
        bumpArchive: normalizedOpts.bumpArchive ?? true,
      });
    },
    [syncWorkspace]
  );

  // Hydrate immediately from SWR localStorage cache when authorized, then revalidate silently
  useEffect(() => {
    if (!isAuthorized) {
      syncEpochRef.current += 1;
      syncAbortRef.current?.abort();
      syncAbortRef.current = null;
      syncInFlightRef.current = null;
      syncPendingRef.current = null;
      probeInFlightRef.current = null;
      lastRevisionRef.current = null;
      setSyncing(false);
      return;
    }

    const cached = readWorkspaceCache();
    if (cached) {
      rawProjectsRef.current = cached.projects;
      allTasksRef.current = cached.allTasks;
      archivedCountRef.current = cached.archivedCount;
      setRawProjects(cached.projects);
      setAllTasks(cached.allTasks);
      setArchivedCount(cached.archivedCount);
      setLoading(false);

      if (selectedTaskCodeRef.current) {
        const seed =
          cached.allTasks.find(
            (item) =>
              item.code.toUpperCase() ===
              selectedTaskCodeRef.current?.toUpperCase()
          ) ?? null;
        if (seed) setSelectedTaskSeed(seed);
      }
    }

    void syncWorkspace({ silent: Boolean(cached) });

    return () => {
      syncAbortRef.current?.abort();
    };
  }, [isAuthorized, syncWorkspace]);

  // Foreground smart polling (30s) + focus/visibility return revalidation (4s throttle)
  useEffect(() => {
    if (
      !isAuthorized ||
      typeof window === "undefined" ||
      typeof document === "undefined"
    ) {
      return;
    }

    let pollTimer: number | null = null;

    const stopPolling = () => {
      if (pollTimer !== null) {
        window.clearInterval(pollTimer);
        pollTimer = null;
      }
    };

    const startPolling = () => {
      if (pollTimer !== null || document.visibilityState !== "visible") {
        return;
      }
      pollTimer = window.setInterval(() => {
        if (document.visibilityState !== "visible") {
          stopPolling();
          return;
        }
        void probeAndSyncIfChanged();
      }, POLL_INTERVAL_MS);
    };

    const revalidateOnReturn = () => {
      if (document.visibilityState !== "visible") return;
      if (typeof navigator !== "undefined" && navigator.onLine === false) {
        return;
      }
      if (
        Date.now() - lastRevalidateAtRef.current <
        FOCUS_REVALIDATE_THROTTLE_MS
      ) {
        return;
      }
      void probeAndSyncIfChanged();
    };

    const handleVisibilityChange = () => {
      if (document.visibilityState === "visible") {
        startPolling();
        revalidateOnReturn();
      } else {
        stopPolling();
      }
    };

    const handleFocus = () => {
      revalidateOnReturn();
    };

    if (document.visibilityState === "visible") {
      startPolling();
    }

    document.addEventListener("visibilitychange", handleVisibilityChange);
    window.addEventListener("focus", handleFocus);

    return () => {
      stopPolling();
      document.removeEventListener("visibilitychange", handleVisibilityChange);
      window.removeEventListener("focus", handleFocus);
    };
  }, [isAuthorized, probeAndSyncIfChanged]);

  // Zero-latency in-memory derivations (ZERO network requests on project/filter switch)
  const projectCounts = useMemo(
    () => deriveProjectCounts(allTasks),
    [allTasks]
  );

  const projects = useMemo(
    () => applyProjectCounts(rawProjects, projectCounts),
    [rawProjects, projectCounts]
  );

  const projectsById = useMemo(() => {
    const map: Record<string, Project> = {};
    for (const p of projects) {
      map[p.id] = p;
    }
    return map;
  }, [projects]);

  const sidebarTotalTaskCount = allTasks.length;

  const filteredTasks = useMemo(
    () => filterWorkspaceTasks(allTasks, filters),
    [allTasks, filters]
  );

  const digest = useMemo<Digest>(
    () => deriveDigest(allTasks, filters),
    [allTasks, filters]
  );

  const availableTags = useMemo(
    () => deriveAvailableTags(allTasks, filteredTasks, filters.projectId, locale),
    [allTasks, filteredTasks, filters.projectId, locale]
  );

  const availableEpics = useMemo(
    () => deriveAvailableEpics(allTasks, filters.projectId, locale),
    [allTasks, filters.projectId, locale]
  );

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
        tags: exists
          ? prev.tags.filter((item) => item !== tag)
          : [...prev.tags, tag],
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
      const nextProjects = [...rawProjectsRef.current, created];
      rawProjectsRef.current = nextProjects;
      setRawProjects(nextProjects);
      persistSnapshot(
        nextProjects,
        allTasksRef.current,
        archivedCountRef.current
      );
      selectProject(created.id);
      lastRevisionRef.current = null;
      void probeAndSyncIfChanged({ reconcileLocal: true });
    },
    [persistSnapshot, probeAndSyncIfChanged, selectProject]
  );

  const deleteProject = useCallback(
    async (project: Project) => {
      const prevProjects = rawProjectsRef.current;
      const prevTasks = allTasksRef.current;
      const removedCodes = new Set(
        prevTasks
          .filter((item) => item.projectId === project.id)
          .map((item) => item.code.toUpperCase())
      );
      const nextProjects = prevProjects.filter((p) => p.id !== project.id);
      const remainingTasks = recomputeTaskDependencies(
        prevTasks.filter((item) => item.projectId !== project.id),
        { removedCodes }
      );

      rawProjectsRef.current = nextProjects;
      allTasksRef.current = remainingTasks;
      setRawProjects(nextProjects);
      setAllTasks(remainingTasks);
      persistSnapshot(nextProjects, remainingTasks, archivedCountRef.current);

      if (filtersRef.current.projectId === project.id) {
        selectProject(undefined);
      }
      try {
        await api.deleteProject(project.id);
        lastRevisionRef.current = null;
        void syncWorkspace({ silent: true, bumpArchive: true });
      } catch (err) {
        rawProjectsRef.current = prevProjects;
        allTasksRef.current = prevTasks;
        setRawProjects(prevProjects);
        setAllTasks(prevTasks);
        persistSnapshot(prevProjects, prevTasks, archivedCountRef.current);
        if (!isUnauthorizedError(err)) {
          toast.error(
            getErrorMessage(
              err,
              translateCurrent("workspace.deleteProjectError")
            )
          );
        }
        void syncWorkspace({ silent: true });
      }
    },
    [persistSnapshot, selectProject, syncWorkspace, toast]
  );

  const createTask = useCallback(
    async (input: CreateTaskInput) => {
      const created = stripTaskDetail(await api.createTask(input));
      const projectKnown = rawProjectsRef.current.some(
        (p) => p.id === created.projectId
      );
      commitAllTasks((prev) =>
        recomputeTaskDependencies([created, ...prev], {
          changedCodes: [created.code],
        })
      );
      lastRevisionRef.current = null;
      if (!projectKnown) {
        void syncWorkspace({ silent: true });
      } else {
        void probeAndSyncIfChanged({ reconcileLocal: true });
      }
    },
    [commitAllTasks, probeAndSyncIfChanged, syncWorkspace]
  );

  const patchTask = useCallback(
    async (
      code: string,
      patch: UpdateTaskInput,
      opts?: { rethrowConflict?: boolean }
    ): Promise<Task | null> => {
      const prevTasks = allTasksRef.current;
      const { expectedUpdatedAt: _ignored, ...optimisticPatch } = patch;
      const targetBefore = prevTasks.find((item) => item.code === code);

      commitAllTasks((list) => {
        if (optimisticPatch.archived === true) {
          const extra = new Map<string, LocalDepState>();
          if (targetBefore) {
            extra.set(code.toUpperCase(), {
              bucket: optimisticPatch.bucket ?? targetBefore.bucket,
              archivedAt: new Date().toISOString(),
            });
          }
          const filtered = list.filter((item) => item.code !== code);
          return recomputeTaskDependencies(filtered, {
            changedCodes: [code],
            extraDepStates: extra,
          });
        }

        const updatedList = list.map((item) => {
          if (item.code !== code) return item;
          const nextPriority = optimisticPatch.priority ?? item.priority;
          const nextUrgency = optimisticPatch.urgency ?? item.urgency;
          return {
            ...item,
            ...optimisticPatch,
            quadrant: computeQuadrant(nextPriority, nextUrgency),
          };
        });

        const bucketChanged = optimisticPatch.bucket !== undefined;
        const depsChanged = optimisticPatch.dependsOn !== undefined;
        if (!bucketChanged && !depsChanged) {
          return updatedList;
        }
        return recomputeTaskDependencies(updatedList, {
          changedCodes: bucketChanged ? [code] : undefined,
          selfChangedCodes: depsChanged ? [code] : undefined,
        });
      });

      try {
        const updated = await api.updateTask(code, patch);
        const compactUpdated = stripTaskDetail(updated);

        commitAllTasks((prev) => {
          if (compactUpdated.archivedAt) {
            const extra = new Map<string, LocalDepState>([
              [
                compactUpdated.code.toUpperCase(),
                {
                  bucket: compactUpdated.bucket,
                  archivedAt: compactUpdated.archivedAt,
                },
              ],
            ]);
            return recomputeTaskDependencies(
              prev.filter((item) => item.code !== code),
              { changedCodes: [compactUpdated.code], extraDepStates: extra }
            );
          }

          const exists = prev.some((item) => item.code === code);
          const replaced = exists
            ? prev.map((item) => (item.code === code ? compactUpdated : item))
            : [compactUpdated, ...prev];
          return recomputeTaskDependencies(replaced, {
            changedCodes: [compactUpdated.code],
          });
        });

        lastRevisionRef.current = null;
        if (patch.archived !== undefined) {
          setArchiveRefreshSignal((n) => n + 1);
          void syncWorkspace({ silent: true });
        } else {
          void probeAndSyncIfChanged({ reconcileLocal: true });
        }
        return updated;
      } catch (err) {
        if (isConflictError(err)) {
          const serverTask = err.details?.currentTask as Task | undefined;
          if (serverTask && serverTask.code === code) {
            const compactServer = stripTaskDetail(serverTask);
            commitAllTasks((prev) => {
              if (compactServer.archivedAt) {
                const extra = new Map<string, LocalDepState>([
                  [
                    compactServer.code.toUpperCase(),
                    {
                      bucket: compactServer.bucket,
                      archivedAt: compactServer.archivedAt,
                    },
                  ],
                ]);
                return recomputeTaskDependencies(
                  prev.filter((item) => item.code !== code),
                  { changedCodes: [compactServer.code], extraDepStates: extra }
                );
              }
              return recomputeTaskDependencies(
                prev.map((item) =>
                  item.code === code ? compactServer : item
                ),
                { changedCodes: [compactServer.code] }
              );
            });
          } else {
            void syncWorkspace({ silent: true });
          }
          if (opts?.rethrowConflict) {
            throw err;
          }
          toast.error(translateCurrent("workspace.conflictToast"));
          return null;
        }

        // Revert optimistic update on non-conflict failure
        allTasksRef.current = prevTasks;
        setAllTasks(prevTasks);
        persistSnapshot(
          rawProjectsRef.current,
          prevTasks,
          archivedCountRef.current
        );
        if (!isUnauthorizedError(err)) {
          toast.error(
            getErrorMessage(err, translateCurrent("workspace.saveTaskError"))
          );
        }
        void syncWorkspace({ silent: true });
        return null;
      }
    },
    [commitAllTasks, persistSnapshot, probeAndSyncIfChanged, syncWorkspace, toast]
  );

  const syncTaskUpdatedAt = useCallback(
    (code: string, updatedAt: string) => {
      const upper = code.toUpperCase();
      commitAllTasks((list) =>
        list.map((item) =>
          item.code.toUpperCase() === upper ? { ...item, updatedAt } : item
        )
      );
      lastRevisionRef.current = null;
      void probeAndSyncIfChanged({ reconcileLocal: true });
    },
    [commitAllTasks, probeAndSyncIfChanged]
  );

  const archiveTask = useCallback(
    async (code: string, archived: boolean): Promise<Task | null> => {
      const prevTasks = allTasksRef.current;
      const prevArchivedCount = archivedCountRef.current;

      if (archived) {
        const target = prevTasks.find((item) => item.code === code);
        const extra = new Map<string, LocalDepState>();
        if (target) {
          extra.set(code.toUpperCase(), {
            bucket: target.bucket,
            archivedAt: new Date().toISOString(),
          });
        }
        const nextTasks = recomputeTaskDependencies(
          prevTasks.filter((item) => item.code !== code),
          { changedCodes: [code], extraDepStates: extra }
        );
        const nextArchived = prevArchivedCount + 1;
        allTasksRef.current = nextTasks;
        archivedCountRef.current = nextArchived;
        setAllTasks(nextTasks);
        setArchivedCount(nextArchived);
        persistSnapshot(rawProjectsRef.current, nextTasks, nextArchived);
      } else {
        const nextArchived = Math.max(0, prevArchivedCount - 1);
        archivedCountRef.current = nextArchived;
        setArchivedCount(nextArchived);
        persistSnapshot(rawProjectsRef.current, prevTasks, nextArchived);
      }

      try {
        const updated = await api.updateTask(code, { archived });
        if (!archived) {
          const compactRestored = stripTaskDetail(updated);
          commitAllTasks((prev) => {
            const exists = prev.some((item) => item.code === code);
            const nextList = exists
              ? prev.map((item) =>
                  item.code === code ? compactRestored : item
                )
              : [compactRestored, ...prev];
            return recomputeTaskDependencies(nextList, {
              changedCodes: [compactRestored.code],
            });
          });
        }
        lastRevisionRef.current = null;
        void syncWorkspace({ silent: true, bumpArchive: true });
        return updated;
      } catch (err) {
        allTasksRef.current = prevTasks;
        archivedCountRef.current = prevArchivedCount;
        setAllTasks(prevTasks);
        setArchivedCount(prevArchivedCount);
        persistSnapshot(rawProjectsRef.current, prevTasks, prevArchivedCount);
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
        void syncWorkspace({ silent: true, bumpArchive: true });
        return null;
      }
    },
    [commitAllTasks, persistSnapshot, syncWorkspace, toast]
  );

  const deleteTask = useCallback(
    async (code: string): Promise<boolean> => {
      const prevTasks = allTasksRef.current;
      const prevArchivedCount = archivedCountRef.current;
      const wasInActive = prevTasks.some((item) => item.code === code);
      const removedCodes = new Set([code.toUpperCase()]);
      const nextTasks = recomputeTaskDependencies(
        prevTasks.filter((item) => item.code !== code),
        { removedCodes }
      );
      const nextArchived = wasInActive
        ? prevArchivedCount
        : Math.max(0, prevArchivedCount - 1);

      allTasksRef.current = nextTasks;
      archivedCountRef.current = nextArchived;
      setAllTasks(nextTasks);
      setArchivedCount(nextArchived);
      persistSnapshot(rawProjectsRef.current, nextTasks, nextArchived);

      try {
        await api.deleteTask(code);
        lastRevisionRef.current = null;
        void syncWorkspace({ silent: true, bumpArchive: true });
        return true;
      } catch (err) {
        allTasksRef.current = prevTasks;
        archivedCountRef.current = prevArchivedCount;
        setAllTasks(prevTasks);
        setArchivedCount(prevArchivedCount);
        persistSnapshot(rawProjectsRef.current, prevTasks, prevArchivedCount);
        if (!isUnauthorizedError(err)) {
          toast.error(
            getErrorMessage(err, translateCurrent("workspace.deleteTaskError"))
          );
        }
        void syncWorkspace({ silent: true, bumpArchive: true });
        return false;
      }
    },
    [persistSnapshot, syncWorkspace, toast]
  );

  const resetForLogout = useCallback(() => {
    syncEpochRef.current += 1;
    syncAbortRef.current?.abort();
    syncAbortRef.current = null;
    syncInFlightRef.current = null;
    syncPendingRef.current = null;
    probeInFlightRef.current = null;
    lastRevisionRef.current = null;
    clearWorkspaceCache();

    selectedTaskCodeRef.current = null;
    rawProjectsRef.current = [];
    allTasksRef.current = [];
    archivedCountRef.current = 0;

    setSelectedTaskCode(null);
    setSelectedTaskSeed(null);
    setFilters(EMPTY_FILTERS);
    setRawProjects([]);
    setAllTasks([]);
    setArchivedCount(0);
    setSyncing(false);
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
    tasks: filteredTasks,
    visibleTasks: filteredTasks,
    allTasks,
    archivedCount,
    projectCounts,
    sidebarTotalTaskCount,
    archiveRefreshSignal,
    availableTags,
    availableEpics,
    digest,
    loading,
    syncing,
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
