import type { RefObject } from "react";
import {
  Grid2x2,
  PanelLeft,
  Plus,
  RefreshCw,
  Search,
  Table2,
  X,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { useI18n, type MessageKey } from "@/lib/i18n";
import type { ViewMode } from "@/lib/types";
import { cn } from "@/lib/utils";

interface TopBarProps {
  onToggleSidebar: () => void;
  viewMode: ViewMode;
  onChangeViewMode: (mode: ViewMode) => void;
  searchQuery: string;
  onSearchChange: (q: string) => void;
  searchInputRef?: RefObject<HTMLInputElement | null>;
  onRefresh: () => void;
  syncing?: boolean;
  onOpenCreateTask: () => void;
}

const VIEW_TABS: Array<{
  id: ViewMode;
  labelKey: MessageKey;
  icon: typeof Table2;
}> = [
  { id: "matrix", labelKey: "topBar.viewMatrix", icon: Grid2x2 },
  { id: "table", labelKey: "topBar.viewTable", icon: Table2 },
];

export function TopBar({
  onToggleSidebar,
  viewMode,
  onChangeViewMode,
  searchQuery,
  onSearchChange,
  searchInputRef,
  onRefresh,
  syncing = false,
  onOpenCreateTask,
}: TopBarProps) {
  const { t } = useI18n();

  return (
    <header className="sticky top-0 z-30 h-[calc(3rem+env(safe-area-inset-top))] shrink-0 border-b border-line bg-surface/90 pt-safe backdrop-blur-md">
      <div className="flex h-full items-center justify-between gap-2 px-3 sm:px-5">
        {/* Left: Sidebar Toggle + 2-View Segmented Control */}
        <div className="flex items-center gap-2 sm:gap-3 shrink-0">
          <Tooltip>
            <TooltipTrigger asChild>
              <button
                type="button"
                onClick={onToggleSidebar}
                aria-label={t("topBar.toggleSidebar")}
                className="inline-flex h-7.5 w-7.5 items-center justify-center rounded-md text-fg-muted transition-colors hover:bg-surface-hover hover:text-fg cursor-pointer"
              >
                <PanelLeft className="h-4 w-4" />
              </button>
            </TooltipTrigger>
            <TooltipContent>{t("topBar.toggleSidebar")}</TooltipContent>
          </Tooltip>

          <div className="inline-flex items-center rounded-md bg-surface-secondary p-0.5">
            {VIEW_TABS.map(({ id, labelKey, icon: Icon }) => {
              const active = viewMode === id;
              const label = t(labelKey);
              return (
                <Tooltip key={id}>
                  <TooltipTrigger asChild>
                    <button
                      type="button"
                      onClick={() => onChangeViewMode(id)}
                      aria-pressed={active}
                      className={cn(
                        "inline-flex h-6.5 items-center justify-center gap-1.5 rounded-[5px] px-2 sm:px-2.5 text-[12px] font-medium transition-colors duration-150 cursor-pointer whitespace-nowrap",
                        active
                          ? "bg-surface-elevated text-fg shadow-[var(--wlp-shadow-xs)]"
                          : "text-fg-muted hover:text-fg"
                      )}
                    >
                      <Icon className="h-3.5 w-3.5 shrink-0" />
                      <span className="hidden sm:inline">{label}</span>
                    </button>
                  </TooltipTrigger>
                  <TooltipContent className="sm:hidden">{label}</TooltipContent>
                </Tooltip>
              );
            })}
          </div>
        </div>

        {/* Right: Minimal Search + New Task */}
        <div className="flex items-center gap-1.5 sm:gap-2 min-w-0">
          <div className="relative w-28 focus-within:w-40 sm:w-44 sm:focus-within:w-52 transition-[width] duration-150">
            <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-fg-muted" />
            <input
              ref={searchInputRef}
              type="text"
              value={searchQuery}
              onChange={(e) => onSearchChange(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Escape") {
                  e.preventDefault();
                  if (searchQuery) {
                    onSearchChange("");
                  } else {
                    e.currentTarget.blur();
                  }
                }
              }}
              placeholder={t("topBar.searchPlaceholder")}
              aria-label={t("topBar.searchPlaceholder")}
              aria-keyshortcuts="/"
              className="h-7.5 w-full rounded-md border border-transparent bg-surface-secondary pl-8 pr-6 text-[12.5px] font-medium text-fg placeholder:font-normal placeholder:text-fg-subtle transition-colors duration-150 focus:border-line-strong focus:bg-surface focus:outline-none"
            />
            {searchQuery && (
              <button
                type="button"
                onClick={() => onSearchChange("")}
                aria-label={t("topBar.clearSearch")}
                className="absolute right-2 top-1/2 -translate-y-1/2 text-fg-muted hover:text-fg cursor-pointer"
              >
                <X className="h-3 w-3" />
              </button>
            )}
          </div>

          <Tooltip>
            <TooltipTrigger asChild>
              <button
                type="button"
                onClick={onRefresh}
                aria-label={t("topBar.refresh")}
                aria-keyshortcuts="r"
                aria-busy={syncing}
                className="inline-flex h-7.5 w-7.5 shrink-0 items-center justify-center rounded-md text-fg-muted transition-colors hover:bg-surface-hover hover:text-fg cursor-pointer"
              >
                <RefreshCw
                  className={cn("h-3.5 w-3.5", syncing && "animate-spin")}
                />
              </button>
            </TooltipTrigger>
            <TooltipContent>{t("topBar.refreshTooltip")}</TooltipContent>
          </Tooltip>

          <Button
            onClick={onOpenCreateTask}
            aria-label={t("topBar.newTask")}
            className="h-7.5 rounded-md px-2 sm:px-3 text-[12.5px] font-medium shrink-0"
          >
            <Plus className="h-3.5 w-3.5" />
            <span className="hidden sm:inline">{t("topBar.newTask")}</span>
          </Button>
        </div>
      </div>
    </header>
  );
}
