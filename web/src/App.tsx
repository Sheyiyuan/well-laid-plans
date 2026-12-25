import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ArchiveDialog } from "@/components/ArchiveDialog";
import { AuthGate } from "@/components/AuthGate";
import { CreateProjectDialog } from "@/components/CreateProjectDialog";
import { CreateTaskDialog } from "@/components/CreateTaskDialog";
import { MatrixView } from "@/components/MatrixView";
import { SettingsDialog } from "@/components/SettingsDialog";
import { Sidebar } from "@/components/Sidebar";
import { TableView } from "@/components/TableView";
import { TaskDetailSheet } from "@/components/TaskDetailSheet";
import { TopBar } from "@/components/TopBar";
import { ConfirmProvider } from "@/components/ui/confirm-dialog";
import { ToastProvider, useToast } from "@/components/ui/toast";
import {
  api,
  getErrorMessage,
  isAbortError,
  isUnauthorizedError,
  setUnauthorizedListener,
} from "@/lib/api";
import { computeQuadrant } from "@/lib/constants";
import type {
  AuthStatus,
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

function readInitialViewMode(): ViewMode {
  try {
    const stored = localStorage.getItem(VIEW_STORAGE_KEY);
    if (stored === "table" || stored === "matrix") return stored;
  } catch {
    // ignore storage errors
  }
  return "matrix";
}

function isEditableElement(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return true;
  if (target.isContentEditable) return true;
  return Boolean(target.closest("[contenteditable='true']"));
}

function AppShell() {
  const toast = useToast();
  const searchInputRef = useRef<HTMLInputElement | null>(null);

  const [authChecked, setAuthChecked] = useState(false);
  const [authStatus, setAuthStatus] = useState<AuthStatus | null>(null);

  const [projects, setProjects] = useState<Project[]>([]);
  const [tasks, setTasks] = useState<Task[]>([]);
  const [allTasksIndex, setAllTasksIndex] = useState<Task[]>([]);
  const [archivedCount, setArchivedCount] = useState(0);
  const tasksAbortRef = useRef<AbortController | null>(null);
  const tasksSeqRef = useRef(0);
  const indexSeqRef = useRef(0);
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

  const [viewMode, setViewMode] = useState<ViewMode>(readInitialViewMode);
  const [groupByEpic, setGroupByEpic] = useState(false);
  const [filters, setFilters] = useState<FilterState>(EMPTY_FILTERS);

  const [sidebarDesktopOpen, setSidebarDesktopOpen] = useState(true);
  const [sidebarMobileOpen, setSidebarMobileOpen] = useState(false);

  const [selectedTaskCode, setSelectedTaskCode] = useState<string | null>(null);
  const [selectedTaskSeed, setSelectedTaskSeed] = useState<Task | null>(null);
  const [createTaskOpen, setCreateTaskOpen] = useState(false);
  const [createProjectOpen, setCreateProjectOpen] = useState(false);
  const [archiveOpen, setArchiveOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [loading, setLoading] = useState(true);

  const isAuthorized = Boolean(
    authStatus?.authenticated || authStatus?.authDisabled
  );

  const handleChangeViewMode = useCallback((mode: ViewMode) => {
    setViewMode(mode);
    try {
      localStorage.setItem(VIEW_STORAGE_KEY, mode);
    } catch {
      // ignore storage errors
    }
  }, []);

  const checkAuth = useCallback(async () => {
    try {
      const status = await api.getAuthStatus();
      setAuthStatus(status);
    } catch {
      setAuthStatus({
        setupRequired: false,
        authenticated: false,
        authDisabled: false,
      });
    } finally {
      setAuthChecked(true);
    }
  }, []);

  useEffect(() => {
    void checkAuth();
  }, [checkAuth]);

  useEffect(() => {
    setUnauthorizedListener(() => {
      setAuthStatus((prev) => ({
        setupRequired: prev?.setupRequired ?? false,
        authenticated: false,
        authDisabled: false,
      }));
    });
    return () => setUnauthorizedListener(null);
  }, []);

  const loadProjects = useCallback(async () => {
    try {
      const fetchedProjects = await api.getProjects();
      setProjects(fetchedProjects);
    } catch (err) {
      if (!isUnauthorizedError(err)) {
        toast.error(getErrorMessage(err, "加载项目失败"));
      }
    }
  }, [toast]);

  const loadArchivedCount = useCallback(async () => {
    try {
      const count = await api.getArchivedCount();
      setArchivedCount(count);
    } catch (err) {
      if (!isUnauthorizedError(err) && !isAbortError(err)) {
        toast.error(getErrorMessage(err, "加载归档计数失败"));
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
      for (const t of res.tasks) {
        byProject[t.projectId] = (byProject[t.projectId] ?? 0) + 1;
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
          for (const t of tasksRes.tasks) {
            byProject[t.projectId] = (byProject[t.projectId] ?? 0) + 1;
          }
          setGlobalCounts({ total: tasksRes.tasks.length, byProject });
        }
      } catch (err) {
        if (seq !== tasksSeqRef.current || isAbortError(err)) {
          return;
        }
        if (!isUnauthorizedError(err)) {
          toast.error(getErrorMessage(err, "加载需求失败"));
        }
      } finally {
        if (seq === tasksSeqRef.current) {
          setLoading(false);
        }
      }
    },
    [toast]
  );

  const isFiltered = Boolean(
    filters.projectId ||
      filters.bucket ||
      filters.tags.length > 0 ||
      filters.epic ||
      filters.q?.trim()
  );

  const refreshAll = useCallback(() => {
    void loadProjects();
    void loadTasksAndDigest(filters);
    void loadArchivedCount();
    if (isFiltered) {
      void loadAllTasksIndex();
    }
    setArchiveRefreshSignal((n) => n + 1);
  }, [
    filters,
    isFiltered,
    loadProjects,
    loadTasksAndDigest,
    loadArchivedCount,
    loadAllTasksIndex,
  ]);

  const isFilteredRef = useRef(isFiltered);
  isFilteredRef.current = isFiltered;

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

  useEffect(() => {
    if (!isAuthorized) return;
    function onKeyDown(e: KeyboardEvent) {
      if (e.metaKey || e.ctrlKey || e.altKey || e.isComposing) return;
      if (
        createTaskOpen ||
        createProjectOpen ||
        archiveOpen ||
        settingsOpen ||
        Boolean(selectedTaskCode)
      ) {
        return;
      }
      if (document.querySelector('[role="dialog"], [role="alertdialog"]')) {
        return;
      }
      if (
        isEditableElement(e.target) ||
        isEditableElement(document.activeElement)
      ) {
        return;
      }

      if (e.key === "n" && !e.shiftKey) {
        e.preventDefault();
        setCreateTaskOpen(true);
      } else if (e.key === "/") {
        e.preventDefault();
        searchInputRef.current?.focus();
        searchInputRef.current?.select();
      } else if (e.key === "1" && !e.shiftKey) {
        e.preventDefault();
        handleChangeViewMode("matrix");
      } else if (e.key === "2" && !e.shiftKey) {
        e.preventDefault();
        handleChangeViewMode("table");
      }
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [
    isAuthorized,
    createTaskOpen,
    createProjectOpen,
    archiveOpen,
    settingsOpen,
    selectedTaskCode,
    handleChangeViewMode,
  ]);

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

  // Refine multi-tag client-side if more than one tag is selected
  const visibleTasks = useMemo(() => {
    if (filters.tags.length <= 1) return tasks;
    return tasks.filter((t) =>
      filters.tags.every((tag) => t.tags.includes(tag))
    );
  }, [tasks, filters.tags]);

  // Accurately tally tags from tasks first, then backfill any zero-count rawTags
  const availableTags = useMemo(() => {
    const countMap = new Map<string, number>();
    for (const t of tasks) {
      for (const tag of t.tags) {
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
      .sort(
        (a, b) => b.count - a.count || a.name.localeCompare(b.name, "zh-CN")
      );
  }, [rawTags, tasks]);

  // Prefer backend EpicInfo (done/total) directly; only backfill when rawEpics are plain strings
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
      for (const t of tasks) {
        const epicName = t.epic?.trim();
        if (!epicName) continue;
        const curr = stats.get(epicName) ?? { total: 0, done: 0 };
        curr.total += 1;
        if (t.bucket === "done") curr.done += 1;
        stats.set(epicName, curr);
      }
      for (const [name, st] of stats.entries()) {
        map.set(name, { name, total: st.total, done: st.done });
      }
    }

    return Array.from(map.values()).sort((a, b) =>
      a.name.localeCompare(b.name, "zh-CN")
    );
  }, [rawEpics, tasks]);

  const hasActiveFilters = useMemo(() => {
    return Boolean(
      filters.bucket ||
        filters.tags.length > 0 ||
        filters.epic ||
        filters.q?.trim()
    );
  }, [filters]);

  function handleToggleSidebar() {
    if (window.innerWidth >= 1024) {
      setSidebarDesktopOpen((v) => !v);
    } else {
      setSidebarMobileOpen((v) => !v);
    }
  }

  function handleSelectProject(projectId?: string) {
    setFilters((prev) => ({ ...prev, projectId }));
  }

  function handleToggleBucket(bucket: Bucket) {
    setFilters((prev) => ({
      ...prev,
      bucket: prev.bucket === bucket ? undefined : bucket,
    }));
  }

  function handleToggleTag(tag: string) {
    setFilters((prev) => {
      const exists = prev.tags.includes(tag);
      return {
        ...prev,
        tags: exists ? prev.tags.filter((t) => t !== tag) : [...prev.tags, tag],
      };
    });
  }

  function handleToggleEpic(epic: string) {
    setFilters((prev) => ({
      ...prev,
      epic: prev.epic === epic ? undefined : epic,
    }));
  }

  function handleClearFilters() {
    setFilters((prev) => ({
      ...EMPTY_FILTERS,
      projectId: prev.projectId,
    }));
  }

  async function handleCreateProject(input: {
    name: string;
    color: string;
    prefix?: string;
  }) {
    const created = await api.createProject(input);
    setProjects((prev) => [...prev, created]);
    handleSelectProject(created.id);
  }

  async function handleDeleteProject(project: Project) {
    const prevProjects = projects;
    setProjects((prev) => prev.filter((p) => p.id !== project.id));
    if (filters.projectId === project.id) {
      handleSelectProject(undefined);
    }
    try {
      await api.deleteProject(project.id);
      refreshAll();
    } catch (err) {
      setProjects(prevProjects);
      if (!isUnauthorizedError(err)) {
        toast.error(getErrorMessage(err, "删除项目失败"));
      }
      void loadProjects();
    }
  }

  async function handleCreateTask(input: CreateTaskInput) {
    const created = await api.createTask(input);
    setTasks((prev) => [created, ...prev]);
    setAllTasksIndex((prev) => [created, ...prev]);
    void loadTasksAndDigest(filters);
    void loadProjects();
    if (isFiltered) {
      void loadAllTasksIndex();
    }
  }

  const handlePatchTask = useCallback(
    async (code: string, patch: UpdateTaskInput): Promise<Task | null> => {
      const applyOptimistic = (list: Task[]) =>
        list.map((t) => {
          if (t.code !== code) return t;
          const nextPriority = patch.priority ?? t.priority;
          const nextUrgency = patch.urgency ?? t.urgency;
          return {
            ...t,
            ...patch,
            quadrant: computeQuadrant(nextPriority, nextUrgency),
          };
        });
      setTasks(applyOptimistic);
      setAllTasksIndex(applyOptimistic);

      try {
        const updated = await api.updateTask(code, patch);
        setTasks((prev) => prev.map((t) => (t.code === code ? updated : t)));
        setAllTasksIndex((prev) =>
          prev.map((t) => (t.code === code ? updated : t))
        );
        void loadTasksAndDigest(filters);
        if (isFiltered) {
          void loadAllTasksIndex();
        }
        if (patch.projectId !== undefined) {
          void loadProjects();
        }
        return updated;
      } catch (err) {
        if (!isUnauthorizedError(err)) {
          toast.error(getErrorMessage(err, "保存需求失败"));
        }
        void loadTasksAndDigest(filters);
        if (isFiltered) {
          void loadAllTasksIndex();
        }
        return null;
      }
    },
    [filters, isFiltered, loadAllTasksIndex, loadProjects, loadTasksAndDigest, toast]
  );

  const handleArchiveTask = useCallback(
    async (code: string, archived: boolean): Promise<boolean> => {
      if (archived) {
        setTasks((prev) => prev.filter((t) => t.code !== code));
      }
      try {
        await api.updateTask(code, { archived });
        return true;
      } catch (err) {
        if (!isUnauthorizedError(err)) {
          toast.error(
            getErrorMessage(err, archived ? "归档失败" : "恢复失败")
          );
        }
        return false;
      } finally {
        refreshAll();
      }
    },
    [refreshAll, toast]
  );

  async function handleDeleteTask(code: string): Promise<boolean> {
    setTasks((prev) => prev.filter((t) => t.code !== code));
    try {
      await api.deleteTask(code);
      return true;
    } catch (err) {
      if (!isUnauthorizedError(err)) {
        toast.error(getErrorMessage(err, "删除需求失败"));
      }
      return false;
    } finally {
      refreshAll();
    }
  }

  function handleOpenTask(task: Task) {
    setSelectedTaskSeed(task);
    setSelectedTaskCode(task.code);
  }

  async function handleLogout() {
    try {
      await api.logout();
    } catch (err) {
      if (!isUnauthorizedError(err)) {
        toast.error(getErrorMessage(err, "退出登录失败"));
      }
    }
    setSettingsOpen(false);
    setArchiveOpen(false);
    setSelectedTaskCode(null);
    setProjects([]);
    setTasks([]);
    setAllTasksIndex([]);
    setArchivedCount(0);
    setGlobalCounts({ total: 0, byProject: {} });
    setDigest(null);
    setLoading(true);
    await checkAuth();
  }

  async function handleAuthSuccess() {
    setLoading(true);
    await checkAuth();
  }

  if (!authChecked) {
    return <div className="min-h-screen bg-surface" />;
  }

  if (!isAuthorized) {
    return (
      <AuthGate
        setupRequired={Boolean(authStatus?.setupRequired)}
        onSuccess={() => void handleAuthSuccess()}
      />
    );
  }

  return (
    <div className="flex min-h-screen bg-surface text-fg">
      <Sidebar
        openDesktop={sidebarDesktopOpen}
        openMobile={sidebarMobileOpen}
        onCloseMobile={() => setSidebarMobileOpen(false)}
        projects={projects}
        projectCounts={globalCounts.byProject}
        totalTaskCount={sidebarTotalTaskCount}
        digest={digest}
        filters={filters}
        availableEpics={availableEpics}
        availableTags={availableTags}
        hasActiveFilters={hasActiveFilters}
        viewMode={viewMode}
        groupByEpic={groupByEpic}
        onSelectProject={handleSelectProject}
        onOpenCreateProject={() => setCreateProjectOpen(true)}
        onDeleteProject={(p) => void handleDeleteProject(p)}
        onToggleBucket={handleToggleBucket}
        onToggleEpic={handleToggleEpic}
        onToggleGroupByEpic={() => setGroupByEpic((v) => !v)}
        onToggleTag={handleToggleTag}
        onClearFilters={handleClearFilters}
        username={authStatus?.username}
        authDisabled={authStatus?.authDisabled}
        archivedCount={archivedCount}
        onOpenArchive={() => setArchiveOpen(true)}
        onOpenSettings={() => setSettingsOpen(true)}
        onLogout={() => void handleLogout()}
      />

      <div className="flex min-h-screen min-w-0 flex-1 flex-col">
        <TopBar
          onToggleSidebar={handleToggleSidebar}
          viewMode={viewMode}
          onChangeViewMode={handleChangeViewMode}
          searchQuery={filters.q ?? ""}
          onSearchChange={(q) => setFilters((prev) => ({ ...prev, q }))}
          searchInputRef={searchInputRef}
          onOpenCreateTask={() => setCreateTaskOpen(true)}
        />

        {viewMode === "matrix" ? (
          <main className="flex min-h-0 flex-1 flex-col">
            {loading && tasks.length === 0 ? (
              <div className="flex-1 bg-surface" />
            ) : (
              <MatrixView
                tasks={visibleTasks}
                projectsById={projectsById}
                activeBucketFilter={filters.bucket}
                onSelectTask={handleOpenTask}
                onPatchTask={(code, patch) => void handlePatchTask(code, patch)}
              />
            )}
          </main>
        ) : (
          <main className="flex-1 px-3 pb-10 sm:px-6">
            {loading && tasks.length === 0 ? (
              <div className="mt-4 space-y-2">
                <div className="h-9 rounded-md bg-surface-secondary animate-pulse" />
                <div className="h-9 rounded-md bg-surface-secondary animate-pulse" />
                <div className="h-9 rounded-md bg-surface-secondary animate-pulse" />
              </div>
            ) : (
              <TableView
                tasks={visibleTasks}
                allTasks={allTasksIndex.length > 0 ? allTasksIndex : tasks}
                projectsById={projectsById}
                groupByEpic={groupByEpic}
                onSelectTask={handleOpenTask}
                onPatchTask={(code, patch) => void handlePatchTask(code, patch)}
              />
            )}
          </main>
        )}
      </div>

      <TaskDetailSheet
        taskCode={selectedTaskCode}
        initialTask={selectedTaskSeed}
        allTasks={allTasksIndex.length > 0 ? allTasksIndex : tasks}
        projectsById={projectsById}
        onClose={() => setSelectedTaskCode(null)}
        onPatchTask={handlePatchTask}
        onArchiveTask={handleArchiveTask}
        onDeleteTask={handleDeleteTask}
      />

      <CreateTaskDialog
        open={createTaskOpen}
        onOpenChange={setCreateTaskOpen}
        projects={projects}
        defaultProjectId={filters.projectId}
        onCreate={handleCreateTask}
      />

      <CreateProjectDialog
        open={createProjectOpen}
        onOpenChange={setCreateProjectOpen}
        onCreate={handleCreateProject}
      />

      <ArchiveDialog
        open={archiveOpen}
        onOpenChange={setArchiveOpen}
        projectsById={projectsById}
        onSelectTask={handleOpenTask}
        onChanged={refreshAll}
        refreshSignal={archiveRefreshSignal}
      />

      <SettingsDialog
        open={settingsOpen}
        onOpenChange={setSettingsOpen}
        username={authStatus?.username}
        authDisabled={authStatus?.authDisabled}
        onDataChanged={refreshAll}
      />
    </div>
  );
}

export function App() {
  return (
    <ToastProvider>
      <ConfirmProvider>
        <AppShell />
      </ConfirmProvider>
    </ToastProvider>
  );
}

export default App;
