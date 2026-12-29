import { useCallback, useEffect, useRef, useState } from "react";
import { ArchiveDialog } from "@/components/ArchiveDialog";
import { AuthGate } from "@/components/AuthGate";
import { CreateProjectDialog } from "@/components/CreateProjectDialog";
import { CreateTaskDialog } from "@/components/CreateTaskDialog";
import { TaskDetailSheet } from "@/components/detail/TaskDetailSheet";
import { MatrixView } from "@/components/matrix/MatrixView";
import { SettingsDialog } from "@/components/settings/SettingsDialog";
import { Sidebar } from "@/components/Sidebar";
import { TableView } from "@/components/TableView";
import { TopBar } from "@/components/TopBar";
import { ConfirmProvider } from "@/components/ui/confirm-dialog";
import { ToastProvider, useToast } from "@/components/ui/toast";
import { useWorkspace } from "@/hooks/useWorkspace";
import {
  api,
  getErrorMessage,
  isUnauthorizedError,
  setUnauthorizedListener,
} from "@/lib/api";
import { useI18n } from "@/lib/i18n";
import type { AuthStatus } from "@/lib/types";
import { clearWorkspaceCache } from "@/lib/workspaceCache";

function isEditableElement(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return true;
  if (target.isContentEditable) return true;
  return Boolean(target.closest("[contenteditable='true']"));
}

function hasOpenOverlay(): boolean {
  return Boolean(
    document.querySelector(
      '[role="dialog"], [role="alertdialog"], [role="listbox"], [data-radix-popper-content-wrapper]'
    )
  );
}

function AppShell() {
  const toast = useToast();
  const { t } = useI18n();
  const searchInputRef = useRef<HTMLInputElement | null>(null);

  const [authChecked, setAuthChecked] = useState(false);
  const [authStatus, setAuthStatus] = useState<AuthStatus | null>(null);

  const [sidebarDesktopOpen, setSidebarDesktopOpen] = useState(true);
  const [sidebarMobileOpen, setSidebarMobileOpen] = useState(false);
  const [createTaskOpen, setCreateTaskOpen] = useState(false);
  const [createProjectOpen, setCreateProjectOpen] = useState(false);
  const [archiveOpen, setArchiveOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);

  const isAuthorized = Boolean(
    authStatus?.authenticated || authStatus?.authDisabled
  );

  const workspace = useWorkspace(isAuthorized);
  const resetForLogoutRef = useRef(workspace.resetForLogout);
  resetForLogoutRef.current = workspace.resetForLogout;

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
      clearWorkspaceCache();
      resetForLogoutRef.current();
      setAuthStatus((prev) => ({
        setupRequired: prev?.setupRequired ?? false,
        authenticated: false,
        authDisabled: false,
      }));
    });
    return () => setUnauthorizedListener(null);
  }, []);

  useEffect(() => {
    if (!isAuthorized) return;
    function onKeyDown(e: KeyboardEvent) {
      if (e.metaKey || e.ctrlKey || e.altKey || e.isComposing) return;
      if (
        createTaskOpen ||
        createProjectOpen ||
        archiveOpen ||
        settingsOpen ||
        sidebarMobileOpen ||
        Boolean(workspace.selectedTaskCode)
      ) {
        return;
      }
      if (hasOpenOverlay()) {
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
        workspace.changeViewMode("matrix");
      } else if (e.key === "2" && !e.shiftKey) {
        e.preventDefault();
        workspace.changeViewMode("table");
      } else if (e.key === "r" && !e.shiftKey) {
        e.preventDefault();
        workspace.refreshAll({ manual: true });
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
    sidebarMobileOpen,
    workspace.selectedTaskCode,
    workspace.changeViewMode,
    workspace.refreshAll,
  ]);

  const handleCloseMobileSidebar = useCallback(() => {
    setSidebarMobileOpen(false);
  }, []);

  function handleToggleSidebar() {
    if (window.innerWidth >= 1024) {
      setSidebarDesktopOpen((v) => !v);
    } else {
      setSidebarMobileOpen((v) => !v);
    }
  }

  async function handleLogout() {
    try {
      await api.logout();
    } catch (err) {
      if (!isUnauthorizedError(err)) {
        toast.error(getErrorMessage(err, t("workspace.logoutError")));
      }
    }
    setSettingsOpen(false);
    setArchiveOpen(false);
    setAuthStatus((prev) => ({
      setupRequired: prev?.setupRequired ?? false,
      authenticated: false,
      authDisabled: false,
    }));
    workspace.resetForLogout();
    await checkAuth();
  }

  async function handleAuthSuccess() {
    workspace.setLoading(true);
    await checkAuth();
  }

  if (!authChecked) {
    return <div className="min-h-dvh bg-surface" />;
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
    <div className="flex min-h-dvh bg-surface text-fg">
      <Sidebar
        data={{
          projects: workspace.projects,
          projectCounts: workspace.projectCounts,
          totalTaskCount: workspace.sidebarTotalTaskCount,
          digest: workspace.digest,
          availableEpics: workspace.availableEpics,
          availableTags: workspace.availableTags,
          archivedCount: workspace.archivedCount,
          username: authStatus?.username,
          authDisabled: authStatus?.authDisabled,
        }}
        filters={{
          state: workspace.filters,
          hasActive: workspace.hasActiveFilters,
          viewMode: workspace.viewMode,
          groupByEpic: workspace.groupByEpic,
        }}
        actions={{
          onSelectProject: workspace.selectProject,
          onOpenCreateProject: () => setCreateProjectOpen(true),
          onDeleteProject: (p) => void workspace.deleteProject(p),
          onToggleBucket: workspace.toggleBucket,
          onToggleEpic: workspace.toggleEpic,
          onToggleGroupByEpic: workspace.toggleGroupByEpic,
          onToggleTag: workspace.toggleTag,
          onClearFilters: workspace.clearFilters,
          onOpenArchive: () => setArchiveOpen(true),
          onOpenSettings: () => setSettingsOpen(true),
          onLogout: () => void handleLogout(),
        }}
        layout={{
          openDesktop: sidebarDesktopOpen,
          openMobile: sidebarMobileOpen,
          onCloseMobile: handleCloseMobileSidebar,
        }}
      />

      <div className="flex min-h-dvh min-w-0 flex-1 flex-col">
        <TopBar
          onToggleSidebar={handleToggleSidebar}
          viewMode={workspace.viewMode}
          onChangeViewMode={workspace.changeViewMode}
          searchQuery={workspace.filters.q ?? ""}
          onSearchChange={workspace.setSearchQuery}
          searchInputRef={searchInputRef}
          onRefresh={() => workspace.refreshAll({ manual: true })}
          syncing={workspace.syncing}
          onOpenCreateTask={() => setCreateTaskOpen(true)}
        />

        {workspace.viewMode === "matrix" ? (
          <main
            key="view-matrix"
            className="wlp-fade-in flex min-h-0 flex-1 flex-col"
          >
            {workspace.loading && workspace.tasks.length === 0 ? (
              <div className="flex-1 bg-surface" />
            ) : (
              <MatrixView
                tasks={workspace.visibleTasks}
                projectsById={workspace.projectsById}
                activeBucketFilter={workspace.filters.bucket}
                activeTaskCode={workspace.selectedTaskCode}
                onSelectTask={workspace.openTask}
                onPatchTask={(code, patch) =>
                  void workspace.patchTask(code, patch)
                }
              />
            )}
          </main>
        ) : (
          <main
            key="view-table"
            className="wlp-fade-in flex-1 px-3 pb-[calc(2.5rem+env(safe-area-inset-bottom))] sm:px-6"
          >
            {workspace.loading && workspace.tasks.length === 0 ? (
              <div className="mt-4 space-y-2">
                <div className="h-9 rounded-md bg-surface-secondary animate-pulse" />
                <div className="h-9 rounded-md bg-surface-secondary animate-pulse" />
                <div className="h-9 rounded-md bg-surface-secondary animate-pulse" />
              </div>
            ) : (
              <TableView
                tasks={workspace.visibleTasks}
                allTasks={workspace.allTasks}
                projectsById={workspace.projectsById}
                groupByEpic={workspace.groupByEpic}
                transitionKey={workspace.filters.projectId ?? "all"}
                onSelectTask={workspace.openTask}
                onPatchTask={(code, patch) =>
                  void workspace.patchTask(code, patch)
                }
              />
            )}
          </main>
        )}
      </div>

      <TaskDetailSheet
        taskCode={workspace.selectedTaskCode}
        initialTask={workspace.selectedTaskSeed}
        allTasks={workspace.allTasks}
        projects={workspace.projects}
        projectsById={workspace.projectsById}
        onClose={workspace.closeTask}
        onPatchTask={workspace.patchTask}
        onTaskUpdatedAtChange={workspace.syncTaskUpdatedAt}
        onArchiveTask={workspace.archiveTask}
        onDeleteTask={workspace.deleteTask}
        onRefreshWorkspace={workspace.refreshAll}
      />

      <CreateTaskDialog
        open={createTaskOpen}
        onOpenChange={setCreateTaskOpen}
        projects={workspace.projects}
        defaultProjectId={workspace.filters.projectId}
        onCreate={workspace.createTask}
      />

      <CreateProjectDialog
        open={createProjectOpen}
        onOpenChange={setCreateProjectOpen}
        onCreate={workspace.createProject}
      />

      <ArchiveDialog
        open={archiveOpen}
        onOpenChange={setArchiveOpen}
        projectsById={workspace.projectsById}
        onSelectTask={workspace.openTask}
        onChanged={workspace.refreshAll}
        refreshSignal={workspace.archiveRefreshSignal}
      />

      <SettingsDialog
        open={settingsOpen}
        onOpenChange={setSettingsOpen}
        username={authStatus?.username}
        authDisabled={authStatus?.authDisabled}
        onDataChanged={workspace.refreshAll}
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
