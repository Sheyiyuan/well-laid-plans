import type { RefObject } from "react";
import {
  Grid2x2,
  PanelLeft,
  Plus,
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
import type { ViewMode } from "@/lib/types";
import { cn } from "@/lib/utils";

interface TopBarProps {
  onToggleSidebar: () => void;
  viewMode: ViewMode;
  onChangeViewMode: (mode: ViewMode) => void;
  searchQuery: string;
  onSearchChange: (q: string) => void;
  searchInputRef?: RefObject<HTMLInputElement | null>;
  onOpenCreateTask: () => void;
}

const VIEW_TABS: Array<{
  id: ViewMode;
  label: string;
  icon: typeof Table2;
}> = [
  { id: "matrix", label: "概览", icon: Grid2x2 },
  { id: "table", label: "数据表", icon: Table2 },
];

export function TopBar({
  onToggleSidebar,
  viewMode,
  onChangeViewMode,
  searchQuery,
  onSearchChange,
  searchInputRef,
  onOpenCreateTask,
}: TopBarProps) {
  return (
    <header className="sticky top-0 z-30 h-12 shrink-0 border-b border-neutral-200/70 bg-white/90 backdrop-blur-md">
      <div className="flex h-full items-center justify-between gap-2 px-3 sm:px-5">
        {/* Left: Sidebar Toggle + 2-View Segmented Control */}
        <div className="flex items-center gap-2 sm:gap-3 shrink-0">
          <Tooltip>
            <TooltipTrigger asChild>
              <button
                type="button"
                onClick={onToggleSidebar}
                aria-label="切换侧栏"
                className="inline-flex h-7.5 w-7.5 items-center justify-center rounded-md text-neutral-500 transition-colors hover:bg-neutral-100 hover:text-neutral-950 cursor-pointer"
              >
                <PanelLeft className="h-4 w-4" />
              </button>
            </TooltipTrigger>
            <TooltipContent>切换侧栏</TooltipContent>
          </Tooltip>

          <div className="inline-flex items-center rounded-md bg-neutral-100/80 p-0.5">
            {VIEW_TABS.map(({ id, label, icon: Icon }) => {
              const active = viewMode === id;
              return (
                <Tooltip key={id}>
                  <TooltipTrigger asChild>
                    <button
                      type="button"
                      onClick={() => onChangeViewMode(id)}
                      className={cn(
                        "inline-flex h-6.5 items-center justify-center gap-1.5 rounded-[5px] px-2 sm:px-2.5 text-[12px] font-medium transition-colors duration-150 cursor-pointer whitespace-nowrap",
                        active
                          ? "bg-white text-neutral-950 shadow-[0_1px_2px_rgba(0,0,0,0.06)]"
                          : "text-neutral-500 hover:text-neutral-900"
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
            <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-neutral-400" />
            <input
              ref={searchInputRef}
              type="text"
              value={searchQuery}
              onChange={(e) => onSearchChange(e.target.value)}
              placeholder="搜索"
              aria-keyshortcuts="/"
              className="h-7.5 w-full rounded-md border border-transparent bg-neutral-100/70 pl-8 pr-6 text-[12.5px] font-medium text-neutral-900 placeholder:font-normal placeholder:text-neutral-400 transition-colors duration-150 focus:border-neutral-300 focus:bg-white focus:outline-none"
            />
            {searchQuery && (
              <button
                type="button"
                onClick={() => onSearchChange("")}
                className="absolute right-2 top-1/2 -translate-y-1/2 text-neutral-400 hover:text-neutral-800 cursor-pointer"
              >
                <X className="h-3 w-3" />
              </button>
            )}
          </div>

          <Button
            onClick={onOpenCreateTask}
            className="h-7.5 rounded-md bg-neutral-900 px-2 sm:px-3 text-[12.5px] font-medium text-white hover:bg-neutral-800 shrink-0"
          >
            <Plus className="h-3.5 w-3.5" />
            <span className="hidden sm:inline">新建</span>
          </Button>
        </div>
      </div>
    </header>
  );
}
