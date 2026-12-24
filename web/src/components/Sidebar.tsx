import { useEffect, useState } from "react";
import {
  Archive,
  Check,
  ChevronDown,
  ChevronRight,
  Layers2,
  LogOut,
  Plus,
  Settings,
  Trash2,
  User,
  X,
} from "lucide-react";
import { BrandLogo } from "@/components/BrandLogo";
import { StatusGlyph } from "@/components/TaskIcons";
import { useConfirm } from "@/components/ui/confirm-dialog";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { BUCKET_META, BUCKETS } from "@/lib/constants";
import type {
  Bucket,
  Digest,
  EpicInfo,
  FilterState,
  Project,
  ViewMode,
} from "@/lib/types";
import { cn } from "@/lib/utils";

interface SidebarProps {
  openDesktop: boolean;
  openMobile: boolean;
  onCloseMobile: () => void;
  projects: Project[];
  projectCounts: Record<string, number>;
  totalTaskCount: number;
  digest: Digest | null;
  filters: FilterState;
  availableEpics: EpicInfo[];
  availableTags: Array<{ name: string; count: number }>;
  hasActiveFilters: boolean;
  viewMode: ViewMode;
  groupByEpic: boolean;
  onSelectProject: (projectId?: string) => void;
  onOpenCreateProject: () => void;
  onDeleteProject: (project: Project) => void;
  onToggleBucket: (bucket: Bucket) => void;
  onToggleEpic: (epic: string) => void;
  onToggleGroupByEpic: () => void;
  onToggleTag: (tag: string) => void;
  onClearFilters: () => void;
  username?: string;
  authDisabled?: boolean;
  archivedCount: number;
  onOpenArchive: () => void;
  onOpenSettings: () => void;
  onLogout: () => void;
}

export function Sidebar({
  openDesktop,
  openMobile,
  onCloseMobile,
  projects,
  projectCounts,
  totalTaskCount,
  digest,
  filters,
  availableEpics,
  availableTags,
  hasActiveFilters,
  viewMode,
  groupByEpic,
  onSelectProject,
  onOpenCreateProject,
  onDeleteProject,
  onToggleBucket,
  onToggleEpic,
  onToggleGroupByEpic,
  onToggleTag,
  onClearFilters,
  username,
  authDisabled,
  archivedCount,
  onOpenArchive,
  onOpenSettings,
  onLogout,
}: SidebarProps) {
  const confirm = useConfirm();
  const [manageOpenDesktop, setManageOpenDesktop] = useState(false);
  const [manageOpenMobile, setManageOpenMobile] = useState(false);
  const [epicsExpanded, setEpicsExpanded] = useState(true);
  const [tagsExpanded, setTagsExpanded] = useState(true);

  useEffect(() => {
    if (!openMobile) return;
    function onKeyDown(e: KeyboardEvent) {
      if (e.key === "Escape") onCloseMobile();
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [openMobile, onCloseMobile]);

  const counts = digest?.counts ?? {
    in_progress: 0,
    ready: 0,
    watch: 0,
    needs_decision: 0,
    done: 0,
  };

  function renderContent(isMobile: boolean) {
    const manageOpen = isMobile ? manageOpenMobile : manageOpenDesktop;
    const setManageOpen = isMobile ? setManageOpenMobile : setManageOpenDesktop;
    return (
      <div className="flex h-full w-56 lg:w-56 flex-col bg-[#FBFBFB] select-none">
        {/* Brand Header (h-12 aligned with TopBar) */}
        <div className="flex h-12 shrink-0 items-center justify-between border-b border-neutral-200/70 px-3.5">
          <div className="flex items-center gap-2 min-w-0">
            <BrandLogo className="h-5 w-5 shrink-0" />
            <span className="truncate text-[14px] font-semibold tracking-tight text-neutral-950">
              计划妥当
            </span>
          </div>

          <div className="flex items-center gap-0.5 shrink-0">
            <Popover open={manageOpen} onOpenChange={setManageOpen}>
              <PopoverTrigger asChild>
                <button
                  type="button"
                  aria-label="管理项目"
                  className="inline-flex h-6.5 w-6.5 items-center justify-center rounded-md text-neutral-400 transition-colors hover:bg-neutral-200/60 hover:text-neutral-900 cursor-pointer"
                >
                  <Plus className="h-3.5 w-3.5" />
                </button>
              </PopoverTrigger>
              <PopoverContent align="start" className="w-56 p-1.5">
                {projects.length > 0 && (
                  <div className="mb-1 max-h-52 overflow-y-auto space-y-0.5 border-b border-neutral-100 pb-1.5">
                    {projects.map((project) => (
                      <div
                        key={project.id}
                        className="flex items-center justify-between gap-2 rounded-md px-2 py-1 text-[12.5px] hover:bg-neutral-50"
                      >
                        <button
                          type="button"
                          onClick={() => {
                            onSelectProject(project.id);
                            setManageOpen(false);
                          }}
                          className="flex min-w-0 flex-1 items-center gap-2 text-left font-medium text-neutral-700 hover:text-neutral-950 cursor-pointer"
                        >
                          <span
                            className="h-1.5 w-1.5 rounded-full shrink-0 opacity-80"
                            style={{
                              backgroundColor: project.color || "#52525B",
                            }}
                          />
                          <span className="truncate">{project.name}</span>
                        </button>
                        <button
                          type="button"
                          onClick={async () => {
                            const count =
                              project.taskCount ??
                              project.activeTaskCount ??
                              projectCounts[project.id] ??
                              0;
                            setManageOpen(false);
                            const ok = await confirm({
                              title: `删除项目 ${project.name}`,
                              detail:
                                count > 0
                                  ? `将同时永久删除 ${count} 条需求`
                                  : undefined,
                              confirmText: "删除",
                            });
                            if (ok) onDeleteProject(project);
                          }}
                          aria-label={`删除 ${project.name}`}
                          className="inline-flex h-5 w-5 shrink-0 items-center justify-center rounded text-neutral-300 transition-colors hover:bg-neutral-100 hover:text-rose-600 cursor-pointer"
                        >
                          <Trash2 className="h-3 w-3" />
                        </button>
                      </div>
                    ))}
                  </div>
                )}

                <button
                  type="button"
                  onClick={() => {
                    setManageOpen(false);
                    onOpenCreateProject();
                  }}
                  className="flex w-full items-center gap-1.5 rounded-md px-2 py-1.5 text-[12.5px] font-medium text-neutral-700 transition-colors hover:bg-neutral-100 hover:text-neutral-950 cursor-pointer"
                >
                  <Plus className="h-3.5 w-3.5 text-neutral-400" />
                  <span>新建项目</span>
                </button>
              </PopoverContent>
            </Popover>

            {isMobile && (
              <button
                type="button"
                onClick={onCloseMobile}
                aria-label="关闭侧栏"
                className="inline-flex h-6.5 w-6.5 items-center justify-center rounded-md text-neutral-400 transition-colors hover:bg-neutral-200/60 hover:text-neutral-900 cursor-pointer"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            )}
          </div>
        </div>

        {/* Scrollable Vertical Nav Sections */}
        <div className="flex-1 overflow-y-auto no-scrollbar px-2.5 py-3 space-y-4">
          {/* 1. Projects */}
          <div>
            <div className="px-2 pb-1 text-[11px] font-medium text-neutral-400">
              项目
            </div>
            <div className="space-y-0.5">
              <button
                type="button"
                onClick={() => onSelectProject(undefined)}
                className={cn(
                  "flex h-7.5 w-full items-center justify-between gap-2 rounded-md px-2 text-[12.5px] font-medium transition-colors duration-100 cursor-pointer",
                  !filters.projectId
                    ? "bg-neutral-200/60 text-neutral-950"
                    : "text-neutral-500 hover:bg-neutral-200/40 hover:text-neutral-900"
                )}
              >
                <span className="truncate">全部</span>
                <span className="font-mono text-[11px] text-neutral-400 tabular-nums">
                  {totalTaskCount}
                </span>
              </button>

              {projects.map((project) => {
                const active = filters.projectId === project.id;
                const count =
                  project.activeTaskCount ?? projectCounts[project.id];
                return (
                  <button
                    key={project.id}
                    type="button"
                    onClick={() => onSelectProject(project.id)}
                    className={cn(
                      "flex h-7.5 w-full items-center justify-between gap-2 rounded-md px-2 text-[12.5px] font-medium transition-colors duration-100 cursor-pointer",
                      active
                        ? "bg-neutral-200/60 text-neutral-950"
                        : "text-neutral-500 hover:bg-neutral-200/40 hover:text-neutral-900"
                    )}
                  >
                    <span className="flex min-w-0 items-center gap-2">
                      <span
                        className="h-1.5 w-1.5 rounded-full shrink-0 opacity-80"
                        style={{ backgroundColor: project.color || "#52525B" }}
                      />
                      <span className="truncate">{project.name}</span>
                    </span>
                    {count !== undefined && (
                      <span className="font-mono text-[11px] text-neutral-400 tabular-nums shrink-0">
                        {count}
                      </span>
                    )}
                  </button>
                );
              })}
            </div>
          </div>

          {/* 2. Status Buckets */}
          <div>
            <div className="flex items-center justify-between px-2 pb-1">
              <span className="text-[11px] font-medium text-neutral-400">
                状态
              </span>
              {hasActiveFilters && availableTags.length === 0 && (
                <button
                  type="button"
                  onClick={onClearFilters}
                  className="text-[11px] font-medium text-neutral-400 hover:text-neutral-900 transition-colors cursor-pointer"
                >
                  清除
                </button>
              )}
            </div>
            <div className="space-y-0.5">
              {BUCKETS.map((bucket) => {
                const meta = BUCKET_META[bucket];
                const active = filters.bucket === bucket;
                const count = counts[bucket] ?? 0;
                return (
                  <button
                    key={bucket}
                    type="button"
                    onClick={() => onToggleBucket(bucket)}
                    className={cn(
                      "flex h-7.5 w-full items-center justify-between gap-2 rounded-md px-2 text-[12.5px] font-medium transition-colors duration-100 cursor-pointer",
                      active
                        ? "bg-neutral-200/60 text-neutral-950"
                        : "text-neutral-500 hover:bg-neutral-200/40 hover:text-neutral-900"
                    )}
                  >
                    <span className="flex min-w-0 items-center gap-2">
                      <StatusGlyph bucket={bucket} size={9} />
                      <span className="truncate">{meta.label}</span>
                    </span>
                    <span className="font-mono text-[11px] text-neutral-400 tabular-nums shrink-0">
                      {count}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>

          {/* 3. Epics (collapsible) */}
          {availableEpics.length > 0 && (
            <div>
              <div className="flex items-center justify-between px-2 pb-1">
                <button
                  type="button"
                  onClick={() => setEpicsExpanded((v) => !v)}
                  className="inline-flex items-center gap-1 text-[11px] font-medium text-neutral-400 hover:text-neutral-700 transition-colors cursor-pointer"
                >
                  {epicsExpanded ? (
                    <ChevronDown className="h-3 w-3" />
                  ) : (
                    <ChevronRight className="h-3 w-3" />
                  )}
                  <span>系列</span>
                </button>

                {viewMode === "table" && (
                  <Tooltip>
                    <TooltipTrigger asChild>
                      <button
                        type="button"
                        onClick={onToggleGroupByEpic}
                        aria-label="按系列分组"
                        className={cn(
                          "inline-flex h-5 w-5 items-center justify-center rounded transition-colors cursor-pointer",
                          groupByEpic
                            ? "bg-neutral-200/70 text-neutral-950"
                            : "text-neutral-400 hover:bg-neutral-200/40 hover:text-neutral-800"
                        )}
                      >
                        <Layers2 className="h-3 w-3" />
                      </button>
                    </TooltipTrigger>
                    <TooltipContent>按系列分组</TooltipContent>
                  </Tooltip>
                )}
              </div>

              {epicsExpanded && (
                <div className="space-y-0.5">
                  {availableEpics.map((epic) => {
                    const active = filters.epic === epic.name;
                    return (
                      <button
                        key={epic.name}
                        type="button"
                        onClick={() => onToggleEpic(epic.name)}
                        className={cn(
                          "flex h-7.5 w-full items-center justify-between gap-2 rounded-md px-2 text-[12.5px] font-medium transition-colors duration-100 cursor-pointer",
                          active
                            ? "bg-neutral-200/60 text-neutral-950"
                            : "text-neutral-500 hover:bg-neutral-200/40 hover:text-neutral-900"
                        )}
                      >
                        <span className="truncate">{epic.name}</span>
                        <span className="font-mono text-[10.5px] text-neutral-400 tabular-nums shrink-0">
                          {epic.done}/{epic.total}
                        </span>
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
          )}

          {/* 4. Tags (collapsible, vertical multi-select with zero shift) */}
          {availableTags.length > 0 && (
            <div>
              <div className="flex items-center justify-between px-2 pb-1">
                <button
                  type="button"
                  onClick={() => setTagsExpanded((v) => !v)}
                  className="inline-flex items-center gap-1 text-[11px] font-medium text-neutral-400 hover:text-neutral-700 transition-colors cursor-pointer"
                >
                  {tagsExpanded ? (
                    <ChevronDown className="h-3 w-3" />
                  ) : (
                    <ChevronRight className="h-3 w-3" />
                  )}
                  <span>标签</span>
                </button>

                {hasActiveFilters && (
                  <button
                    type="button"
                    onClick={onClearFilters}
                    className="text-[11px] font-medium text-neutral-400 hover:text-neutral-900 transition-colors cursor-pointer"
                  >
                    清除
                  </button>
                )}
              </div>

              {tagsExpanded && (
                <div className="space-y-0.5">
                  {availableTags.map((tag) => {
                    const selected = filters.tags.includes(tag.name);
                    return (
                      <button
                        key={tag.name}
                        type="button"
                        onClick={() => onToggleTag(tag.name)}
                        className={cn(
                          "flex h-7.5 w-full items-center justify-between gap-2 rounded-md px-2 text-[12.5px] font-medium transition-colors duration-100 cursor-pointer",
                          selected
                            ? "bg-neutral-200/60 text-neutral-950"
                            : "text-neutral-500 hover:bg-neutral-200/40 hover:text-neutral-900"
                        )}
                      >
                        <span className="flex min-w-0 items-center gap-1.5">
                          <Check
                            className={cn(
                              "h-3 w-3 shrink-0 transition-opacity",
                              selected
                                ? "text-neutral-900 opacity-100"
                                : "opacity-0"
                            )}
                          />
                          <span className="truncate">#{tag.name}</span>
                        </span>
                        <span className="font-mono text-[10.5px] text-neutral-400 tabular-nums shrink-0">
                          {tag.count}
                        </span>
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
          )}
        </div>

        {/* Fixed Archive Entry above Account Bar */}
        <div className="shrink-0 border-t border-neutral-200/70 px-2.5 py-1.5">
          <button
            type="button"
            onClick={onOpenArchive}
            className="flex h-7.5 w-full items-center justify-between gap-2 rounded-md px-2 text-[12.5px] font-medium text-neutral-500 transition-colors duration-100 hover:bg-neutral-200/40 hover:text-neutral-900 cursor-pointer"
          >
            <span className="flex items-center gap-2">
              <Archive className="h-3.5 w-3.5 shrink-0 text-neutral-400" />
              <span>归档</span>
            </span>
            <span className="font-mono text-[11px] text-neutral-400 tabular-nums">
              {archivedCount}
            </span>
          </button>
        </div>

        {/* Fixed Bottom Account / API Key Bar */}
        <div className="flex shrink-0 items-center justify-between gap-2 border-t border-neutral-200/70 px-3 py-2.5">
          <div className="flex min-w-0 items-center gap-2 text-[12.5px] font-medium text-neutral-700">
            <User className="h-3.5 w-3.5 shrink-0 text-neutral-400" />
            <span className="truncate">{username || "admin"}</span>
          </div>

          <div className="flex items-center gap-0.5 shrink-0">
            <Tooltip>
              <TooltipTrigger asChild>
                <button
                  type="button"
                  onClick={onOpenSettings}
                  aria-label="设置"
                  className="inline-flex h-6.5 w-6.5 items-center justify-center rounded-md text-neutral-400 transition-colors hover:bg-neutral-200/60 hover:text-neutral-900 cursor-pointer"
                >
                  <Settings className="h-3.5 w-3.5" />
                </button>
              </TooltipTrigger>
              <TooltipContent>设置</TooltipContent>
            </Tooltip>

            {!authDisabled && (
              <Tooltip>
                <TooltipTrigger asChild>
                  <button
                    type="button"
                    onClick={onLogout}
                    aria-label="退出登录"
                    className="inline-flex h-6.5 w-6.5 items-center justify-center rounded-md text-neutral-400 transition-colors hover:bg-neutral-200/60 hover:text-neutral-900 cursor-pointer"
                  >
                    <LogOut className="h-3.5 w-3.5" />
                  </button>
                </TooltipTrigger>
                <TooltipContent>退出登录</TooltipContent>
              </Tooltip>
            )}
          </div>
        </div>
      </div>
    );
  }

  return (
    <>
      {/* Desktop Collapsible Fixed Sidebar (lg+) */}
      <aside
        className={cn(
          "hidden lg:block shrink-0 overflow-hidden transition-[width] duration-200 ease-out border-neutral-200/70",
          openDesktop ? "w-56 border-r" : "w-0 border-r-0"
        )}
      >
        <div className="sticky top-0 h-screen w-56">{renderContent(false)}</div>
      </aside>

      {/* Mobile Slide-out Drawer (< lg) */}
      {openMobile && (
        <div className="fixed inset-0 z-40 lg:hidden">
          <div
            onClick={onCloseMobile}
            className="fixed inset-0 bg-black/20 backdrop-blur-[1px]"
          />
          <div className="fixed inset-y-0 left-0 z-40 h-full w-56 border-r border-neutral-200/80 shadow-[8px_0_24px_rgba(0,0,0,0.08)]">
            {renderContent(true)}
          </div>
        </div>
      )}
    </>
  );
}
