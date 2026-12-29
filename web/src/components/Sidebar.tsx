import { type ReactNode, useEffect, useLayoutEffect, useRef, useState } from "react";
import {
  Archive,
  ChevronRight,
  Hash,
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
  Sheet,
  SheetContent,
  SheetDescription,
  SheetTitle,
} from "@/components/ui/sheet";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { BUCKETS } from "@/lib/constants";
import { getBucketLabel, useI18n } from "@/lib/i18n";
import type {
  Bucket,
  Digest,
  EpicInfo,
  FilterState,
  Project,
  ViewMode,
} from "@/lib/types";
import { cn } from "@/lib/utils";

export interface SidebarData {
  projects: Project[];
  projectCounts: Record<string, number>;
  totalTaskCount: number;
  digest: Digest | null;
  availableEpics: EpicInfo[];
  availableTags: Array<{ name: string; count: number }>;
  archivedCount: number;
  username?: string;
  authDisabled?: boolean;
}

export interface SidebarFilters {
  state: FilterState;
  hasActive: boolean;
  viewMode: ViewMode;
  groupByEpic: boolean;
}

export interface SidebarActions {
  onSelectProject: (projectId?: string) => void;
  onOpenCreateProject: () => void;
  onDeleteProject: (project: Project) => void;
  onToggleBucket: (bucket: Bucket) => void;
  onToggleEpic: (epic: string) => void;
  onToggleGroupByEpic: () => void;
  onToggleTag: (tag: string) => void;
  onClearFilters: () => void;
  onOpenArchive: () => void;
  onOpenSettings: () => void;
  onLogout: () => void;
}

export interface SidebarLayout {
  openDesktop: boolean;
  openMobile: boolean;
  onCloseMobile: () => void;
}

interface SidebarProps {
  data: SidebarData;
  filters: SidebarFilters;
  actions: SidebarActions;
  layout: SidebarLayout;
}

function SmoothHeight({
  open,
  contentKey,
  children,
}: {
  open: boolean;
  contentKey: string;
  children: ReactNode;
}) {
  const innerRef = useRef<HTMLDivElement | null>(null);
  const [height, setHeight] = useState<number | "auto">(open ? "auto" : 0);
  const initializedRef = useRef(false);

  useLayoutEffect(() => {
    const el = innerRef.current;
    if (!el) return;

    const measure = () => {
      setHeight(open ? el.scrollHeight : 0);
    };

    measure();

    let rafId: number | null = null;
    if (!initializedRef.current) {
      rafId = window.requestAnimationFrame(() => {
        initializedRef.current = true;
      });
    }

    if (typeof ResizeObserver === "undefined") {
      return () => {
        if (rafId !== null) window.cancelAnimationFrame(rafId);
      };
    }

    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => {
      if (rafId !== null) window.cancelAnimationFrame(rafId);
      ro.disconnect();
    };
  }, [open, contentKey]);

  return (
    <div
      style={{ height: height === "auto" ? "auto" : `${height}px` }}
      aria-hidden={!open}
      className={cn(
        "overflow-hidden",
        initializedRef.current && "wlp-height-transition"
      )}
    >
      <div ref={innerRef}>{children}</div>
    </div>
  );
}

export function Sidebar({ data, filters, actions, layout }: SidebarProps) {
  const confirm = useConfirm();
  const { locale, t } = useI18n();
  const [manageOpenDesktop, setManageOpenDesktop] = useState(false);
  const [manageOpenMobile, setManageOpenMobile] = useState(false);
  const [epicsExpanded, setEpicsExpanded] = useState(true);
  const [tagsExpanded, setTagsExpanded] = useState(true);

  useEffect(() => {
    if (!layout.openMobile || typeof window === "undefined") return;
    const mq = window.matchMedia("(min-width: 1024px)");
    if (mq.matches) {
      layout.onCloseMobile();
      return;
    }
    const handleChange = (e: MediaQueryListEvent) => {
      if (e.matches) {
        layout.onCloseMobile();
      }
    };
    mq.addEventListener("change", handleChange);
    return () => mq.removeEventListener("change", handleChange);
  }, [layout.openMobile, layout.onCloseMobile]);

  const counts = data.digest?.counts ?? {
    in_progress: 0,
    ready: 0,
    watch: 0,
    needs_decision: 0,
    done: 0,
  };
  const projectTransitionKey = filters.state.projectId ?? "all";
  const epicsContentKey = `${projectTransitionKey}:${data.availableEpics.map((e) => e.name).join("\u0000")}`;
  const tagsContentKey = `${projectTransitionKey}:${data.availableTags.map((tag) => tag.name).join("\u0000")}`;

  function renderContent(isMobile: boolean) {
    const manageOpen = isMobile ? manageOpenMobile : manageOpenDesktop;
    const setManageOpen = isMobile ? setManageOpenMobile : setManageOpenDesktop;

    const closeIfMobile = () => {
      if (isMobile) layout.onCloseMobile();
    };

    return (
      <div className="flex h-full w-56 flex-col bg-surface-secondary select-none">
        {/* Brand Header (h-12 aligned with TopBar) */}
        <div className="flex h-[calc(3rem+env(safe-area-inset-top))] shrink-0 items-center justify-between border-b border-line px-3.5 pt-safe">
          <div className="flex items-center gap-2 min-w-0">
            <BrandLogo className="h-5 w-5 shrink-0" />
            <span className="truncate text-[14px] font-semibold tracking-tight text-fg">
              {t("brand.name")}
            </span>
          </div>

          <div className="flex items-center gap-0.5 shrink-0">
            <Popover open={manageOpen} onOpenChange={setManageOpen}>
              <PopoverTrigger asChild>
                <button
                  type="button"
                  aria-label={t("sidebar.manageProjects")}
                  className="inline-flex h-6.5 w-6.5 items-center justify-center rounded-md text-fg-muted transition-colors hover:bg-surface-hover hover:text-fg cursor-pointer"
                >
                  <Plus className="h-3.5 w-3.5" />
                </button>
              </PopoverTrigger>
              <PopoverContent align="start" className="w-56 p-1.5">
                {data.projects.length > 0 && (
                  <div className="mb-1 max-h-52 overflow-y-auto space-y-0.5 border-b border-line pb-1.5">
                    {data.projects.map((project) => (
                      <div
                        key={project.id}
                        className="flex items-center justify-between gap-2 rounded-md px-2 py-1 text-[12.5px] hover:bg-surface-hover"
                      >
                        <button
                          type="button"
                          onClick={() => {
                            actions.onSelectProject(project.id);
                            setManageOpen(false);
                            closeIfMobile();
                          }}
                          className="flex min-w-0 flex-1 items-center gap-2 text-left font-medium text-fg-secondary hover:text-fg cursor-pointer"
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
                              data.projectCounts[project.id] ??
                              0;
                            setManageOpen(false);
                            const ok = await confirm({
                              title: t("sidebar.deleteProjectTitle", {
                                name: project.name,
                              }),
                              detail:
                                count > 0
                                  ? t("sidebar.deleteProjectDetail", { count })
                                  : undefined,
                              confirmText: t("common.delete"),
                            });
                            if (ok) actions.onDeleteProject(project);
                          }}
                          aria-label={t("sidebar.deleteProjectAria", {
                            name: project.name,
                          })}
                          className="inline-flex h-5 w-5 shrink-0 items-center justify-center rounded text-fg-subtle transition-colors hover:bg-surface-hover hover:text-danger cursor-pointer"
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
                    closeIfMobile();
                    actions.onOpenCreateProject();
                  }}
                  className="flex w-full items-center gap-1.5 rounded-md px-2 py-1.5 text-[12.5px] font-medium text-fg-secondary transition-colors hover:bg-surface-hover hover:text-fg cursor-pointer"
                >
                  <Plus className="h-3.5 w-3.5 text-fg-muted" />
                  <span>{t("sidebar.newProject")}</span>
                </button>
              </PopoverContent>
            </Popover>

            {isMobile && (
              <button
                type="button"
                onClick={layout.onCloseMobile}
                aria-label={t("sidebar.closeSidebar")}
                className="inline-flex h-6.5 w-6.5 items-center justify-center rounded-md text-fg-muted transition-colors hover:bg-surface-hover hover:text-fg cursor-pointer"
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
            <div className="px-2 pb-1 text-[11px] font-medium text-fg-muted">
              {t("sidebar.projects")}
            </div>
            <div className="space-y-0.5">
              <button
                type="button"
                onClick={() => {
                  actions.onSelectProject(undefined);
                  closeIfMobile();
                }}
                className={cn(
                  "flex h-7.5 w-full items-center justify-between gap-2 rounded-md px-2 text-[12.5px] font-medium transition-colors duration-100 cursor-pointer",
                  !filters.state.projectId
                    ? "bg-surface-hover text-fg"
                    : "text-fg-secondary hover:bg-surface-hover/70 hover:text-fg"
                )}
              >
                <span className="truncate">{t("sidebar.allProjects")}</span>
                <span className="font-mono text-[11px] text-fg-muted tabular-nums">
                  {data.totalTaskCount}
                </span>
              </button>

              {data.projects.map((project) => {
                const active = filters.state.projectId === project.id;
                const count =
                  project.activeTaskCount ?? data.projectCounts[project.id];
                return (
                  <button
                    key={project.id}
                    type="button"
                    onClick={() => {
                      actions.onSelectProject(project.id);
                      closeIfMobile();
                    }}
                    className={cn(
                      "flex h-7.5 w-full items-center justify-between gap-2 rounded-md px-2 text-[12.5px] font-medium transition-colors duration-100 cursor-pointer",
                      active
                        ? "bg-surface-hover text-fg"
                        : "text-fg-secondary hover:bg-surface-hover/70 hover:text-fg"
                    )}
                  >
                    <span className="flex min-w-0 items-center gap-2">
                      <span className="inline-flex h-3.5 w-3.5 shrink-0 items-center justify-center">
                        <span
                          className="h-1.5 w-1.5 rounded-full opacity-80"
                          style={{ backgroundColor: project.color || "#52525B" }}
                        />
                      </span>
                      <span className="truncate">{project.name}</span>
                    </span>
                    {count !== undefined && (
                      <span className="font-mono text-[11px] text-fg-muted tabular-nums shrink-0">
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
              <span className="text-[11px] font-medium text-fg-muted">
                {t("sidebar.status")}
              </span>
              {filters.hasActive && (
                <button
                  type="button"
                  onClick={() => {
                    actions.onClearFilters();
                    closeIfMobile();
                  }}
                  className="text-[11px] font-medium text-fg-muted hover:text-fg transition-colors cursor-pointer"
                >
                  {t("common.clear")}
                </button>
              )}
            </div>
            <div className="space-y-0.5">
              {BUCKETS.map((bucket) => {
                const active = filters.state.bucket === bucket;
                const count = counts[bucket] ?? 0;
                return (
                  <button
                    key={bucket}
                    type="button"
                    onClick={() => {
                      actions.onToggleBucket(bucket);
                      closeIfMobile();
                    }}
                    className={cn(
                      "flex h-7.5 w-full items-center justify-between gap-2 rounded-md px-2 text-[12.5px] font-medium transition-colors duration-100 cursor-pointer",
                      active
                        ? "bg-surface-hover text-fg"
                        : "text-fg-secondary hover:bg-surface-hover/70 hover:text-fg"
                    )}
                  >
                    <span className="flex min-w-0 items-center gap-2">
                      <span className="inline-flex h-3.5 w-3.5 shrink-0 items-center justify-center">
                        <StatusGlyph bucket={bucket} size={9} />
                      </span>
                      <span className="truncate">
                        {getBucketLabel(bucket, locale)}
                      </span>
                    </span>
                    <span className="font-mono text-[11px] text-fg-muted tabular-nums shrink-0">
                      {count}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>

          {/* 3. Epics (collapsible, smooth height + fade on project switch) */}
          <div>
            <div className="flex items-center justify-between px-2 pb-1">
              <button
                type="button"
                onClick={() => setEpicsExpanded((v) => !v)}
                aria-expanded={epicsExpanded}
                className="inline-flex items-center gap-1 text-[11px] font-medium text-fg-muted hover:text-fg transition-colors cursor-pointer"
              >
                <ChevronRight
                  className={cn(
                    "h-3 w-3 transition-transform duration-150",
                    epicsExpanded && data.availableEpics.length > 0 && "rotate-90",
                    data.availableEpics.length === 0 && "opacity-40"
                  )}
                />
                <span>{t("sidebar.epics")}</span>
                {data.availableEpics.length === 0 && (
                  <span className="font-mono text-[10px] text-fg-subtle tabular-nums">
                    0
                  </span>
                )}
              </button>

              {filters.viewMode === "table" && (
                <Tooltip>
                  <TooltipTrigger asChild>
                    <button
                      type="button"
                      onClick={actions.onToggleGroupByEpic}
                      aria-label={t("sidebar.groupByEpic")}
                      aria-pressed={filters.groupByEpic}
                      className={cn(
                        "inline-flex h-5 w-5 items-center justify-center rounded transition-colors cursor-pointer",
                        filters.groupByEpic
                          ? "bg-surface-hover text-fg"
                          : "text-fg-muted hover:bg-surface-hover hover:text-fg"
                      )}
                    >
                      <Layers2 className="h-3 w-3" />
                    </button>
                  </TooltipTrigger>
                  <TooltipContent>{t("sidebar.groupByEpic")}</TooltipContent>
                </Tooltip>
              )}
            </div>

            <SmoothHeight
              open={epicsExpanded && data.availableEpics.length > 0}
              contentKey={epicsContentKey}
            >
              <div
                key={projectTransitionKey}
                className="space-y-0.5 wlp-fade-in-fast"
              >
                {data.availableEpics.map((epic) => {
                  const active = filters.state.epic === epic.name;
                  return (
                    <button
                      key={epic.name}
                      type="button"
                      onClick={() => {
                        actions.onToggleEpic(epic.name);
                        closeIfMobile();
                      }}
                      className={cn(
                        "flex h-7.5 w-full items-center justify-between gap-2 rounded-md px-2 text-[12.5px] font-medium transition-colors duration-100 cursor-pointer",
                        active
                          ? "bg-surface-hover text-fg"
                          : "text-fg-secondary hover:bg-surface-hover/70 hover:text-fg"
                      )}
                    >
                      <span className="truncate">{epic.name}</span>
                      <span className="font-mono text-[10.5px] text-fg-muted tabular-nums shrink-0">
                        {epic.done}/{epic.total}
                      </span>
                    </button>
                  );
                })}
              </div>
            </SmoothHeight>
          </div>

          {/* 4. Tags (collapsible, smooth height + fade on project switch) */}
          <div>
            <div className="flex items-center justify-between px-2 pb-1">
              <button
                type="button"
                onClick={() => setTagsExpanded((v) => !v)}
                aria-expanded={tagsExpanded}
                className="inline-flex items-center gap-1 text-[11px] font-medium text-fg-muted hover:text-fg transition-colors cursor-pointer"
              >
                <ChevronRight
                  className={cn(
                    "h-3 w-3 transition-transform duration-150",
                    tagsExpanded && data.availableTags.length > 0 && "rotate-90",
                    data.availableTags.length === 0 && "opacity-40"
                  )}
                />
                <span>{t("sidebar.tags")}</span>
                {data.availableTags.length === 0 && (
                  <span className="font-mono text-[10px] text-fg-subtle tabular-nums">
                    0
                  </span>
                )}
              </button>
            </div>

            <SmoothHeight
              open={tagsExpanded && data.availableTags.length > 0}
              contentKey={tagsContentKey}
            >
              <div
                key={projectTransitionKey}
                className="space-y-0.5 wlp-fade-in-fast"
              >
                {data.availableTags.map((tag) => {
                  const selected = filters.state.tags.includes(tag.name);
                  return (
                    <button
                      key={tag.name}
                      type="button"
                      aria-pressed={selected}
                      onClick={() => {
                        actions.onToggleTag(tag.name);
                        closeIfMobile();
                      }}
                      className={cn(
                        "flex h-7.5 w-full items-center justify-between gap-2 rounded-md px-2 text-[12.5px] font-medium transition-colors duration-100 cursor-pointer",
                        selected
                          ? "bg-surface-hover text-fg"
                          : "text-fg-secondary hover:bg-surface-hover/70 hover:text-fg"
                      )}
                    >
                      <span className="flex min-w-0 items-center gap-2">
                        <span className="inline-flex h-3.5 w-3.5 shrink-0 items-center justify-center">
                          <Hash
                            className={cn(
                              "h-3 w-3 transition-colors",
                              selected ? "text-primary" : "text-fg-subtle"
                            )}
                          />
                        </span>
                        <span className="truncate">{tag.name}</span>
                      </span>
                      <span className="font-mono text-[10.5px] text-fg-muted tabular-nums shrink-0">
                        {tag.count}
                      </span>
                    </button>
                  );
                })}
              </div>
            </SmoothHeight>
          </div>
        </div>

        {/* Fixed Archive Entry above Account Bar */}
        <div className="shrink-0 border-t border-line px-2.5 py-1.5">
          <button
            type="button"
            onClick={() => {
              closeIfMobile();
              actions.onOpenArchive();
            }}
            className="flex h-7.5 w-full items-center justify-between gap-2 rounded-md px-2 text-[12.5px] font-medium text-fg-secondary transition-colors duration-100 hover:bg-surface-hover hover:text-fg cursor-pointer"
          >
            <span className="flex items-center gap-2">
              <Archive className="h-3.5 w-3.5 shrink-0 text-fg-muted" />
              <span>{t("sidebar.archive")}</span>
            </span>
            <span className="font-mono text-[11px] text-fg-muted tabular-nums">
              {data.archivedCount}
            </span>
          </button>
        </div>

        {/* Fixed Bottom Account / API Key Bar */}
        <div className="flex shrink-0 items-center justify-between gap-2 border-t border-line px-3 pt-2.5 pb-[calc(0.625rem+env(safe-area-inset-bottom))]">
          <div className="flex min-w-0 items-center gap-2 text-[12.5px] font-medium text-fg-secondary">
            <User className="h-3.5 w-3.5 shrink-0 text-fg-muted" />
            <span className="truncate">{data.username || "admin"}</span>
          </div>

          <div className="flex items-center gap-0.5 shrink-0">
            <Tooltip>
              <TooltipTrigger asChild>
                <button
                  type="button"
                  onClick={() => {
                    closeIfMobile();
                    actions.onOpenSettings();
                  }}
                  aria-label={t("sidebar.settings")}
                  className="inline-flex h-6.5 w-6.5 items-center justify-center rounded-md text-fg-muted transition-colors hover:bg-surface-hover hover:text-fg cursor-pointer"
                >
                  <Settings className="h-3.5 w-3.5" />
                </button>
              </TooltipTrigger>
              <TooltipContent>{t("sidebar.settings")}</TooltipContent>
            </Tooltip>

            {!data.authDisabled && (
              <Tooltip>
                <TooltipTrigger asChild>
                  <button
                    type="button"
                    onClick={() => {
                      closeIfMobile();
                      actions.onLogout();
                    }}
                    aria-label={t("sidebar.logout")}
                    className="inline-flex h-6.5 w-6.5 items-center justify-center rounded-md text-fg-muted transition-colors hover:bg-surface-hover hover:text-fg cursor-pointer"
                  >
                    <LogOut className="h-3.5 w-3.5" />
                  </button>
                </TooltipTrigger>
                <TooltipContent>{t("sidebar.logout")}</TooltipContent>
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
          "hidden lg:block shrink-0 overflow-hidden transition-[width] duration-200 ease-out border-line",
          layout.openDesktop ? "w-56 border-r" : "w-0 border-r-0"
        )}
      >
        <div className="sticky top-0 h-dvh w-56">{renderContent(false)}</div>
      </aside>

      {/* Mobile Radix Slide-out Sheet (< lg) */}
      <Sheet
        open={layout.openMobile}
        onOpenChange={(open) => {
          if (!open) layout.onCloseMobile();
        }}
      >
        <SheetContent
          side="left"
          hideClose
          className="w-56 p-0 lg:hidden"
        >
          <SheetTitle className="sr-only">{t("sidebar.navigation")}</SheetTitle>
          <SheetDescription className="sr-only">
            {t("brand.name")}
          </SheetDescription>
          {renderContent(true)}
        </SheetContent>
      </Sheet>
    </>
  );
}
