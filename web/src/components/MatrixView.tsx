import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Lock } from "lucide-react";
import { StatusDock } from "@/components/StatusDock";
import {
  BucketPill,
  PriorityPill,
  StatusGlyph,
  TaskTypeIcon,
  UrgencyPill,
} from "@/components/TaskIcons";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  BUCKET_META,
  getTaskQuadrant,
  PRIORITY_META,
  URGENCY_META,
} from "@/lib/constants";
import type {
  Bucket,
  Priority,
  Project,
  Quadrant,
  Task,
  UpdateTaskInput,
  Urgency,
} from "@/lib/types";
import { cn } from "@/lib/utils";

interface MatrixViewProps {
  tasks: Task[];
  projectsById: Record<string, Project>;
  activeBucketFilter?: Bucket;
  onSelectTask: (task: Task) => void;
  onPatchTask: (code: string, patch: UpdateTaskInput) => void;
}

interface QuadrantMeta {
  quadrant: Quadrant;
  roman: string;
  label: string;
  primary?: boolean;
  bounds: { minX: number; maxX: number; minY: number; maxY: number };
}

const QUADRANT_CONFIG: Record<Quadrant, QuadrantMeta> = {
  Q2: {
    quadrant: "Q2",
    roman: "II",
    label: "重要 · 不紧急",
    bounds: { minX: 6, maxX: 44, minY: 10, maxY: 44 },
  },
  Q1: {
    quadrant: "Q1",
    roman: "I",
    label: "重要 · 紧急",
    primary: true,
    bounds: { minX: 56, maxX: 94, minY: 10, maxY: 44 },
  },
  Q4: {
    quadrant: "Q4",
    roman: "III",
    label: "不重要 · 不紧急",
    bounds: { minX: 6, maxX: 44, minY: 56, maxY: 90 },
  },
  Q3: {
    quadrant: "Q3",
    roman: "IV",
    label: "不重要 · 紧急",
    bounds: { minX: 56, maxX: 94, minY: 56, maxY: 90 },
  },
};

const TYPE_GLYPH_COLOR: Record<Task["type"], string> = {
  feature: "text-type-feature",
  bug: "text-type-bug",
  debt: "text-type-debt",
  decision: "text-type-decision",
};

const TYPE_LEGEND: Array<{ type: Task["type"]; label: string }> = [
  { type: "feature", label: "需求" },
  { type: "bug", label: "缺陷" },
  { type: "debt", label: "工程债" },
  { type: "decision", label: "决策" },
];

const URGENCY_X: Record<Urgency, number> = {
  none: 14,
  normal: 37,
  soon: 63,
  urgent: 86,
};

const PRIORITY_Y: Record<Priority, number> = {
  P0: 14,
  P1: 37,
  P2: 63,
  P3: 86,
};

const PRIORITY_RANK: Record<Priority, number> = {
  P0: 0,
  P1: 1,
  P2: 2,
  P3: 3,
};

const URGENCY_RANK: Record<Urgency, number> = {
  urgent: 0,
  soon: 1,
  normal: 2,
  none: 3,
};

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

function xPctToUrgency(xPct: number): Urgency {
  if (xPct < 25) return "none";
  if (xPct < 50) return "normal";
  if (xPct < 75) return "soon";
  return "urgent";
}

function yPctToPriority(yPct: number): Priority {
  if (yPct < 25) return "P0";
  if (yPct < 50) return "P1";
  if (yPct < 75) return "P2";
  return "P3";
}

function pctToQuadrant(xPct: number, yPct: number): Quadrant {
  const right = xPct >= 50;
  const top = yPct < 50;
  if (top && right) return "Q1";
  if (top && !right) return "Q2";
  if (!top && right) return "Q3";
  return "Q4";
}

interface PlottedPoint {
  task: Task;
  x: number;
  y: number;
  quadrant: Quadrant;
}

interface DragState {
  code: string;
  xPct: number;
  yPct: number;
  moved: boolean;
  overDockBucket: Bucket | null;
}

export function MatrixView({
  tasks,
  projectsById,
  activeBucketFilter,
  onSelectTask,
  onPatchTask,
}: MatrixViewProps) {
  const canvasRef = useRef<HTMLDivElement | null>(null);
  const dockCellRefs = useRef<Partial<Record<Bucket, HTMLButtonElement | null>>>(
    {}
  );
  const dragCleanupRef = useRef<(() => void) | null>(null);

  const [showDone, setShowDone] = useState(false);
  const [highlightedBuckets, setHighlightedBuckets] = useState<Set<Bucket>>(
    () => new Set()
  );
  const [highlightedTypes, setHighlightedTypes] = useState<
    Set<Task["type"]>
  >(() => new Set());
  const [hoveredCode, setHoveredCode] = useState<string | null>(null);
  const [selectedCode, setSelectedCode] = useState<string | null>(null);
  const [listQuadrant, setListQuadrant] = useState<Quadrant | null>(null);
  const [dragState, setDragState] = useState<DragState | null>(null);

  useEffect(() => {
    return () => {
      dragCleanupRef.current?.();
      dragCleanupRef.current = null;
    };
  }, []);

  const effectiveShowDone = showDone || activeBucketFilter === "done";

  const registerDockCellRef = useCallback(
    (bucket: Bucket, el: HTMLButtonElement | null) => {
      dockCellRefs.current[bucket] = el;
    },
    []
  );

  const bucketCounts = useMemo<Record<Bucket, number>>(() => {
    const map: Record<Bucket, number> = {
      in_progress: 0,
      ready: 0,
      watch: 0,
      needs_decision: 0,
      done: 0,
    };
    for (const t of tasks) {
      map[t.bucket] += 1;
    }
    return map;
  }, [tasks]);

  const visibleTasks = useMemo(
    () =>
      effectiveShowDone ? tasks : tasks.filter((t) => t.bucket !== "done"),
    [tasks, effectiveShowDone]
  );

  const grouped = useMemo(() => {
    const map: Record<Quadrant, Task[]> = { Q1: [], Q2: [], Q3: [], Q4: [] };
    for (const task of visibleTasks) {
      map[getTaskQuadrant(task)].push(task);
    }
    for (const q of ["Q1", "Q2", "Q3", "Q4"] as Quadrant[]) {
      map[q].sort(
        (a, b) =>
          PRIORITY_RANK[a.priority] - PRIORITY_RANK[b.priority] ||
          URGENCY_RANK[a.urgency] - URGENCY_RANK[b.urgency] ||
          a.code.localeCompare(b.code)
      );
    }
    return map;
  }, [visibleTasks]);

  // Deterministic anti-overlap scatter layout (golden-angle spiral within quadrant bounds)
  const points = useMemo<PlottedPoint[]>(() => {
    const cellGroups = new Map<string, Task[]>();
    for (const task of visibleTasks) {
      const key = `${task.urgency}__${task.priority}`;
      const list = cellGroups.get(key);
      if (list) list.push(task);
      else cellGroups.set(key, [task]);
    }

    const result: PlottedPoint[] = [];
    for (const group of cellGroups.values()) {
      group.sort((a, b) => a.code.localeCompare(b.code));
      group.forEach((task, idx) => {
        const quadrant = getTaskQuadrant(task);
        const bounds = QUADRANT_CONFIG[quadrant].bounds;
        const baseX = URGENCY_X[task.urgency];
        const baseY = PRIORITY_Y[task.priority];

        let dx = 0;
        let dy = 0;
        if (idx > 0) {
          const angle = idx * 2.399963229728653;
          const radius = Math.min(2.8 + Math.sqrt(idx) * 2.4, 9.5);
          dx = Math.cos(angle) * radius * 0.85;
          dy = Math.sin(angle) * radius * 1.15;
        }

        result.push({
          task,
          quadrant,
          x: clamp(baseX + dx, bounds.minX, bounds.maxX),
          y: clamp(baseY + dy, bounds.minY, bounds.maxY),
        });
      });
    }
    return result;
  }, [visibleTasks]);

  const pointsByCode = useMemo(() => {
    const map = new Map<string, PlottedPoint>();
    for (const p of points) map.set(p.task.code, p);
    return map;
  }, [points]);

  // Keep selectedCode valid if filtered out
  useEffect(() => {
    if (selectedCode && !pointsByCode.has(selectedCode)) {
      setSelectedCode(null);
    }
  }, [selectedCode, pointsByCode]);

  const floatPoint = useMemo<PlottedPoint | null>(() => {
    if (dragState?.moved) return null;
    if (hoveredCode && pointsByCode.has(hoveredCode)) {
      return pointsByCode.get(hoveredCode) ?? null;
    }
    if (selectedCode && pointsByCode.has(selectedCode)) {
      return pointsByCode.get(selectedCode) ?? null;
    }
    return null;
  }, [dragState, hoveredCode, selectedCode, pointsByCode]);

  function hitTestDock(clientX: number, clientY: number): Bucket | null {
    for (const bucket of [
      "in_progress",
      "ready",
      "watch",
      "needs_decision",
      "done",
    ] as Bucket[]) {
      const el = dockCellRefs.current[bucket];
      if (!el) continue;
      const rect = el.getBoundingClientRect();
      if (
        clientX >= rect.left &&
        clientX <= rect.right &&
        clientY >= rect.top &&
        clientY <= rect.bottom
      ) {
        return bucket;
      }
    }
    return null;
  }

  function handlePointPointerDown(
    point: PlottedPoint,
    e: React.PointerEvent<HTMLButtonElement>
  ) {
    if (e.button !== 0) return;
    e.stopPropagation();

    dragCleanupRef.current?.();

    const startClientX = e.clientX;
    const startClientY = e.clientY;
    let moved = false;
    let latestX = point.x;
    let latestY = point.y;
    let latestDockBucket: Bucket | null = null;
    let rafId: number | null = null;

    function flushDragFrame() {
      rafId = null;
      setDragState({
        code: point.task.code,
        xPct: latestX,
        yPct: latestY,
        moved: true,
        overDockBucket: latestDockBucket,
      });
    }

    function onMove(ev: PointerEvent) {
      const rect = canvasRef.current?.getBoundingClientRect();
      if (!rect) return;
      const dist = Math.hypot(
        ev.clientX - startClientX,
        ev.clientY - startClientY
      );
      if (!moved && dist > 4) {
        moved = true;
      }
      if (!moved) return;

      latestX = clamp(((ev.clientX - rect.left) / rect.width) * 100, 3, 97);
      latestY = clamp(((ev.clientY - rect.top) / rect.height) * 100, 3, 97);
      latestDockBucket = hitTestDock(ev.clientX, ev.clientY);

      if (rafId === null) {
        rafId = window.requestAnimationFrame(flushDragFrame);
      }
    }

    function cleanup() {
      if (rafId !== null) {
        window.cancelAnimationFrame(rafId);
        rafId = null;
      }
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onCancel);
      if (dragCleanupRef.current === cleanup) {
        dragCleanupRef.current = null;
      }
    }

    function onCancel() {
      cleanup();
      setDragState(null);
    }

    function onUp() {
      cleanup();

      if (moved) {
        setDragState(null);
        setSelectedCode(point.task.code);

        if (latestDockBucket) {
          if (latestDockBucket !== point.task.bucket) {
            onPatchTask(point.task.code, { bucket: latestDockBucket });
          }
          return;
        }

        const nextUrgency = xPctToUrgency(latestX);
        const nextPriority = yPctToPriority(latestY);
        if (
          nextPriority !== point.task.priority ||
          nextUrgency !== point.task.urgency
        ) {
          onPatchTask(point.task.code, {
            priority: nextPriority,
            urgency: nextUrgency,
          });
        }
      } else {
        setDragState(null);
        setSelectedCode(point.task.code);
        onSelectTask(point.task);
      }
    }

    dragCleanupRef.current = cleanup;
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onCancel);
  }

  function handleToggleBucketHighlight(bucket: Bucket) {
    setHighlightedBuckets((prev) => {
      const next = new Set(prev);
      if (next.has(bucket)) next.delete(bucket);
      else next.add(bucket);
      return next;
    });
  }

  const dragTargetQuadrant =
    dragState?.moved && !dragState.overDockBucket
      ? pctToQuadrant(dragState.xPct, dragState.yPct)
      : null;

  const dragTargetPriority =
    dragState?.moved && !dragState.overDockBucket
      ? yPctToPriority(dragState.yPct)
      : null;

  const dragTargetUrgency =
    dragState?.moved && !dragState.overDockBucket
      ? xPctToUrgency(dragState.xPct)
      : null;

  const activeListMeta = listQuadrant ? QUADRANT_CONFIG[listQuadrant] : null;
  const activeListTasks = listQuadrant ? grouped[listQuadrant] : [];

  return (
    <div className="flex flex-1 min-h-0 flex-col bg-surface">
      {/* Type color legend (click to highlight) */}
      <div className="flex shrink-0 items-center justify-end gap-0.5 px-3 pt-2 sm:px-6">
        {TYPE_LEGEND.map(({ type, label }) => {
          const active = highlightedTypes.has(type);
          const count = points.filter(
            (p) =>
              p.task.type === type &&
              (activeBucketFilter === "done" || p.task.bucket !== "done")
          ).length;
          return (
            <button
              key={type}
              type="button"
              onClick={() =>
                setHighlightedTypes((prev) => {
                  const next = new Set(prev);
                  if (next.has(type)) next.delete(type);
                  else next.add(type);
                  return next;
                })
              }
              className={cn(
                "inline-flex h-6 items-center gap-1.5 rounded-md px-2 text-[11.5px] font-medium transition-colors duration-100 cursor-pointer whitespace-nowrap",
                active
                  ? "bg-surface-hover text-fg"
                  : "text-fg-muted hover:bg-surface-secondary hover:text-fg"
              )}
            >
              <span
                className={cn(
                  "h-2 w-2 rounded-full bg-current shrink-0",
                  TYPE_GLYPH_COLOR[type]
                )}
              />
              <span>{label}</span>
              <span className="font-mono text-[10.5px] text-fg-muted tabular-nums">
                {count}
              </span>
            </button>
          );
        })}
      </div>

      {/* Full-height Borderless Cartesian Scatter Canvas */}
      <div className="relative flex-1 min-h-[360px] w-full px-3 pb-2 sm:px-6">
        <div
          ref={canvasRef}
          onClick={() => setSelectedCode(null)}
          className="relative h-full min-h-[344px] w-full bg-surface select-none"
        >
          {/* 4 Interactive Quadrant Zones (right-click -> list dialog) */}
          {(["Q2", "Q1", "Q4", "Q3"] as Quadrant[]).map((q) => {
            const meta = QUADRANT_CONFIG[q];
            const isTop = q === "Q2" || q === "Q1";
            const isLeft = q === "Q2" || q === "Q4";
            const isDragTarget = dragTargetQuadrant === q;
            const count = grouped[q].length;

            return (
              <div
                key={q}
                onContextMenu={(e) => {
                  e.preventDefault();
                  setListQuadrant(q);
                }}
                className={cn(
                  "absolute h-1/2 w-1/2 transition-colors duration-150",
                  isTop ? "top-0" : "top-1/2",
                  isLeft ? "left-0" : "left-1/2",
                  isDragTarget && "bg-surface-secondary/75"
                )}
              >
                {/* Outer-corner quadrant badge (clickable for mobile/trackpad) */}
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    setListQuadrant(q);
                  }}
                  className={cn(
                    "absolute z-10 inline-flex items-center gap-1.5 rounded-md px-2 py-1 text-[11px] font-medium transition-colors hover:bg-surface-hover cursor-pointer",
                    isTop ? "top-2" : "bottom-2",
                    isLeft ? "left-2.5" : "right-2.5"
                  )}
                >
                  <span
                    className={cn(
                      "font-mono",
                      meta.primary ? "text-fg" : "text-fg-muted"
                    )}
                  >
                    {meta.roman}
                  </span>
                  <span className="hidden sm:inline text-fg-muted">
                    {meta.label}
                  </span>
                  <span className="font-mono text-fg-muted tabular-nums">
                    {count}
                  </span>
                </button>
              </div>
            );
          })}

          {/* Subtle 4x4 sub-grid hairlines */}
          <div className="pointer-events-none absolute inset-y-0 left-1/4 w-px bg-matrix-subgrid" />
          <div className="pointer-events-none absolute inset-y-0 left-3/4 w-px bg-matrix-subgrid" />
          <div className="pointer-events-none absolute inset-x-0 top-1/4 h-px bg-matrix-subgrid" />
          <div className="pointer-events-none absolute inset-x-0 top-3/4 h-px bg-matrix-subgrid" />

          {/* Standard Mathematical Cartesian Axes with Arrowheads */}
          {/* Y-axis (Importance) */}
          <div className="pointer-events-none absolute bottom-0 top-1.5 left-1/2 -translate-x-1/2 w-px bg-matrix-axis" />
          <svg
            aria-hidden="true"
            viewBox="0 0 10 10"
            className="pointer-events-none absolute top-0 left-1/2 -translate-x-1/2 h-2.5 w-2.5 text-matrix-axis"
          >
            <polygon points="5,0 9.5,8.5 5,6.8 0.5,8.5" fill="currentColor" />
          </svg>
          <span className="pointer-events-none absolute top-0 left-[calc(50%+10px)] text-[11px] font-medium leading-none text-fg-muted select-none">
            重要度
          </span>

          {/* X-axis (Urgency) */}
          <div className="pointer-events-none absolute left-0 right-1.5 top-1/2 -translate-y-1/2 h-px bg-matrix-axis" />
          <svg
            aria-hidden="true"
            viewBox="0 0 10 10"
            className="pointer-events-none absolute right-0 top-1/2 -translate-y-1/2 h-2.5 w-2.5 text-matrix-axis"
          >
            <polygon points="10,5 1.5,0.5 3.2,5 1.5,9.5" fill="currentColor" />
          </svg>
          <span className="pointer-events-none absolute right-1 bottom-[calc(50%+9px)] text-[11px] font-medium leading-none text-fg-muted select-none">
            紧急度
          </span>

          {/* Scatter Points (Shape = Status, Color = Type) */}
          {points.map((point) => {
            const { task } = point;
            const isDragging =
              dragState?.moved && dragState.code === task.code;
            const x = isDragging ? dragState.xPct : point.x;
            const y = isDragging ? dragState.yPct : point.y;
            const isHovered = hoveredCode === task.code;
            const isSelected = selectedCode === task.code;
            const isActive = isDragging || isHovered || isSelected;
            const showDragPill = isDragging;
            const displayBucket =
              isDragging && dragState.overDockBucket
                ? dragState.overDockBucket
                : task.bucket;
            const isDone = displayBucket === "done";
            const colorClass = isDone
              ? "text-fg-subtle"
              : (TYPE_GLYPH_COLOR[task.type] ?? "text-fg-muted");

            const activeShadow = isActive
              ? "0 0 0 4px var(--wlp-point-halo)"
              : undefined;

            const isDimmed =
              !isActive &&
              ((highlightedBuckets.size > 0 &&
                !highlightedBuckets.has(task.bucket)) ||
                (highlightedTypes.size > 0 &&
                  !highlightedTypes.has(task.type)));

            return (
              <div
                key={task.code}
                style={{ left: `${x}%`, top: `${y}%` }}
                className={cn(
                  "absolute -translate-x-1/2 -translate-y-1/2",
                  isDragging
                    ? "z-40"
                    : isHovered
                      ? "z-30 transition-all duration-200"
                      : isSelected
                        ? "z-20 transition-all duration-200"
                        : "z-10 transition-all duration-300 ease-out"
                )}
              >
                {/* Live Drag Pill */}
                {showDragPill && (
                  <div className="pointer-events-none absolute bottom-full left-1/2 mb-1.5 -translate-x-1/2 whitespace-nowrap rounded border border-line bg-tooltip px-1.5 py-0.5 font-mono text-[10px] font-medium text-tooltip-foreground shadow-[var(--wlp-shadow-xs)]">
                    {dragState.overDockBucket
                      ? `${task.code} → ${BUCKET_META[dragState.overDockBucket].label}`
                      : dragTargetPriority && dragTargetUrgency
                        ? `${task.code} · ${PRIORITY_META[dragTargetPriority].label} ${URGENCY_META[dragTargetUrgency].label}`
                        : task.code}
                  </div>
                )}

                <button
                  type="button"
                  aria-label={`${task.code} ${task.title}`}
                  onClick={(e) => e.stopPropagation()}
                  onPointerDown={(e) => handlePointPointerDown(point, e)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" || e.key === " ") {
                      e.preventDefault();
                      e.stopPropagation();
                      setSelectedCode(task.code);
                      onSelectTask(task);
                    }
                  }}
                  onFocus={() => setHoveredCode(task.code)}
                  onBlur={() =>
                    setHoveredCode((curr) => (curr === task.code ? null : curr))
                  }
                  onMouseEnter={() => setHoveredCode(task.code)}
                  onMouseLeave={() =>
                    setHoveredCode((curr) => (curr === task.code ? null : curr))
                  }
                  onDoubleClick={(e) => {
                    e.stopPropagation();
                    onSelectTask(task);
                  }}
                  onContextMenu={(e) => {
                    e.preventDefault();
                    e.stopPropagation();
                    setListQuadrant(point.quadrant);
                  }}
                  className={cn(
                    "relative flex h-6 w-6 touch-none items-center justify-center rounded-full focus:outline-none focus-visible:ring-2 focus-visible:ring-fg-muted cursor-grab active:cursor-grabbing transition-opacity duration-200",
                    isDimmed
                      ? "opacity-20"
                      : isDone && !isActive
                        ? "opacity-45"
                        : "opacity-100"
                  )}
                >
                  <StatusGlyph
                    bucket={displayBucket}
                    size={11}
                    colorClass={colorClass}
                    style={
                      activeShadow ? { boxShadow: activeShadow } : undefined
                    }
                    className={cn(
                      "transition-transform duration-200",
                      (displayBucket === "ready" || displayBucket === "watch") &&
                        "bg-surface",
                      isActive && "scale-135"
                    )}
                  />
                </button>
              </div>
            );
          })}

          {/* Floating Hover / Selected Detail Card (pointer-events-none, smart edge flip) */}
          {floatPoint && (
            <div
              style={{
                ...(floatPoint.x > 50
                  ? { right: `calc(${100 - floatPoint.x}% + 14px)` }
                  : { left: `calc(${floatPoint.x}% + 14px)` }),
                ...(floatPoint.y > 55
                  ? { bottom: `calc(${100 - floatPoint.y}% - 12px)` }
                  : { top: `calc(${floatPoint.y}% - 12px)` }),
              }}
              className="pointer-events-none absolute z-50 w-[236px] sm:w-[272px] rounded-lg border border-line-strong bg-surface-elevated/95 backdrop-blur-sm px-3.5 py-2.5 shadow-[var(--wlp-shadow-sm)]"
            >
              <div className="flex items-center gap-1.5 text-[11.5px]">
                <span className="font-mono text-fg-muted shrink-0">
                  {floatPoint.task.code}
                </span>
                <TaskTypeIcon
                  type={floatPoint.task.type}
                  className="h-3 w-3 shrink-0"
                />
                {floatPoint.task.isBlocked && (
                  <Lock className="h-3 w-3 shrink-0 text-danger" />
                )}
              </div>

              <div className="mt-1 line-clamp-2 text-[13px] font-medium leading-snug text-fg">
                {floatPoint.task.title}
              </div>

              <div className="mt-2 flex flex-wrap items-center gap-x-2.5 gap-y-1 text-[11.5px]">
                <BucketPill bucket={floatPoint.task.bucket} />
                <PriorityPill priority={floatPoint.task.priority} />
                <UrgencyPill urgency={floatPoint.task.urgency} />
              </div>

              {floatPoint.task.nextAction && (
                <div className="mt-1.5 truncate border-t border-line pt-1.5 text-[11.5px] text-fg-muted">
                  {floatPoint.task.nextAction}
                </div>
              )}
            </div>
          )}
        </div>
      </div>

      {/* Bottom Flush Full-width Status Dock */}
      <StatusDock
        counts={bucketCounts}
        highlightedBuckets={highlightedBuckets}
        showDone={effectiveShowDone}
        dragOverBucket={dragState?.moved ? dragState.overDockBucket : null}
        onToggleBucketHighlight={handleToggleBucketHighlight}
        onToggleShowDone={() => {
          if (activeBucketFilter === "done") return;
          setShowDone((v) => !v);
        }}
        registerCellRef={registerDockCellRef}
      />

      {/* Quadrant Detail List Dialog (right-click quadrant or click corner badge) */}
      <Dialog
        open={Boolean(listQuadrant)}
        onOpenChange={(open) => !open && setListQuadrant(null)}
      >
        <DialogContent className="max-w-[560px] p-0 overflow-hidden">
          {activeListMeta && (
            <>
              <DialogHeader className="border-b border-line px-5 py-3.5 pr-12">
                <DialogTitle className="flex items-center gap-2 text-[14px] font-semibold">
                  <span className="font-mono text-fg-muted">
                    {activeListMeta.roman}
                  </span>
                  <span>{activeListMeta.label}</span>
                  <span className="font-mono text-[12px] font-normal text-fg-muted tabular-nums">
                    {activeListTasks.length}
                  </span>
                </DialogTitle>
              </DialogHeader>

              <div className="max-h-[60vh] overflow-y-auto divide-y divide-line">
                {activeListTasks.length === 0 ? (
                  <div className="py-12 text-center text-xs text-fg-subtle">
                    —
                  </div>
                ) : (
                  activeListTasks.map((task) => {
                    const project = projectsById[task.projectId];
                    const isDone = task.bucket === "done";
                    return (
                      <button
                        key={task.code}
                        type="button"
                        onClick={() => {
                          setListQuadrant(null);
                          onSelectTask(task);
                        }}
                        className={cn(
                          "flex w-full items-center justify-between gap-3 px-5 py-2.5 text-left transition-colors hover:bg-surface-hover cursor-pointer",
                          isDone && "opacity-55"
                        )}
                      >
                        <div className="flex min-w-0 items-center gap-2">
                          {project && (
                            <span
                              className="h-1.5 w-1.5 rounded-full shrink-0 opacity-70"
                              style={{
                                backgroundColor: project.color || "#52525B",
                              }}
                            />
                          )}
                          <span className="font-mono text-[11.5px] text-fg-muted shrink-0">
                            {task.code}
                          </span>
                          {task.isBlocked && (
                            <Lock className="h-3 w-3 shrink-0 text-danger" />
                          )}
                          <span
                            className={cn(
                              "truncate text-[13px] font-medium text-fg",
                              isDone && "line-through text-fg-muted"
                            )}
                          >
                            {task.title}
                          </span>
                        </div>

                        <div className="flex items-center gap-2.5 shrink-0">
                          <BucketPill bucket={task.bucket} />
                          <PriorityPill priority={task.priority} />
                          <UrgencyPill urgency={task.urgency} />
                        </div>
                      </button>
                    );
                  })
                )}
              </div>
            </>
          )}
        </DialogContent>
      </Dialog>
    </div>
  );
}
