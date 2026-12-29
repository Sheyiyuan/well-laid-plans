import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
} from "react";
import { StatusDock } from "@/components/StatusDock";
import { StatusGlyph } from "@/components/TaskIcons";
import {
  getTaskQuadrant,
  PRIORITY_META,
  TASK_TYPES,
} from "@/lib/constants";
import {
  getBucketLabel,
  getQuadrantLabel,
  getTaskTypeLabel,
  getUrgencyLabel,
  useI18n,
} from "@/lib/i18n";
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
import {
  clamp,
  computeMatrixLayout,
  pctToQuadrant,
  PRIORITY_RANK,
  QUADRANT_CONFIG,
  URGENCY_RANK,
  xPctToUrgency,
  yPctToPriority,
  type OverflowCluster,
  type PlottedPoint,
} from "./layout";
import { MatrixHoverCard } from "./MatrixHoverCard";
import {
  QuadrantListDialog,
  type MatrixListScope,
} from "./QuadrantListDialog";

interface MatrixViewProps {
  tasks: Task[];
  projectsById: Record<string, Project>;
  activeBucketFilter?: Bucket;
  activeTaskCode?: string | null;
  onSelectTask: (task: Task) => void;
  onPatchTask: (code: string, patch: UpdateTaskInput) => void;
}

const TYPE_GLYPH_COLOR: Record<Task["type"], string> = {
  feature: "text-type-feature",
  bug: "text-type-bug",
  debt: "text-type-debt",
  decision: "text-type-decision",
};

interface DragState {
  code: string;
  xPct: number;
  yPct: number;
  moved: boolean;
  overDockBucket: Bucket | null;
}

interface ExitingPointItem {
  point: PlottedPoint;
  token: number;
}

interface ExitingOverflowItem {
  cluster: OverflowCluster;
  token: number;
}

const POINT_EXIT_MS = 170;
const POINT_ENTER_MS = 200;

export function MatrixView({
  tasks,
  projectsById,
  activeBucketFilter,
  activeTaskCode,
  onSelectTask,
  onPatchTask,
}: MatrixViewProps) {
  const { locale, t } = useI18n();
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
  const [listSelection, setListSelection] = useState<
    | { kind: "quadrant"; quadrant: Quadrant }
    | {
        kind: "cell";
        key: string;
        priority: Priority;
        urgency: Urgency;
        quadrant: Quadrant;
      }
    | null
  >(null);
  const [dragState, setDragState] = useState<DragState | null>(null);
  const [exitingPoints, setExitingPoints] = useState<ExitingPointItem[]>([]);
  const [enteringCodes, setEnteringCodes] = useState<Map<string, number>>(
    () => new Map()
  );
  const [exitingOverflows, setExitingOverflows] = useState<
    ExitingOverflowItem[]
  >([]);
  const [enteringOverflowKeys, setEnteringOverflowKeys] = useState<
    Map<string, number>
  >(() => new Map());

  const isDraggingRef = useRef(false);
  isDraggingRef.current = Boolean(dragState);
  const prevPointsRef = useRef<PlottedPoint[] | null>(null);
  const prevOverflowsRef = useRef<OverflowCluster[] | null>(null);
  const transitionTokenRef = useRef(0);
  const transitionTimersRef = useRef<Set<number>>(new Set());

  // Clear selectedCode when TaskDetailSheet closes so hover cards do not linger
  const prevActiveTaskRef = useRef<string | null | undefined>(activeTaskCode);
  useEffect(() => {
    if (prevActiveTaskRef.current && !activeTaskCode) {
      setSelectedCode(null);
      setHoveredCode(null);
    }
    prevActiveTaskRef.current = activeTaskCode;
  }, [activeTaskCode]);

  useEffect(() => {
    const timers = transitionTimersRef.current;
    return () => {
      dragCleanupRef.current?.();
      dragCleanupRef.current = null;
      for (const timerId of timers) {
        window.clearTimeout(timerId);
      }
      timers.clear();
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
    for (const item of tasks) {
      map[item.bucket] += 1;
    }
    return map;
  }, [tasks]);

  const visibleTasks = useMemo(
    () =>
      effectiveShowDone ? tasks : tasks.filter((item) => item.bucket !== "done"),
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

  const { points, overflows } = useMemo(
    () => computeMatrixLayout(visibleTasks),
    [visibleTasks]
  );

  const pointsByCode = useMemo(() => {
    const map = new Map<string, PlottedPoint>();
    for (const p of points) map.set(p.task.code, p);
    return map;
  }, [points]);

  const overflowsByKey = useMemo(() => {
    const map = new Map<string, OverflowCluster>();
    for (const c of overflows) map.set(c.key, c);
    return map;
  }, [overflows]);

  useLayoutEffect(() => {
    const prevPoints = prevPointsRef.current;
    const prevOverflows = prevOverflowsRef.current;
    prevPointsRef.current = points;
    prevOverflowsRef.current = overflows;

    if (prevPoints === null || prevOverflows === null) {
      return;
    }

    if (isDraggingRef.current) {
      setExitingPoints([]);
      setEnteringCodes(new Map());
      setExitingOverflows([]);
      setEnteringOverflowKeys(new Map());
      return;
    }

    const prevPointMap = new Map<string, PlottedPoint>();
    for (const p of prevPoints) prevPointMap.set(p.task.code, p);
    const nextPointMap = new Map<string, PlottedPoint>();
    for (const p of points) nextPointMap.set(p.task.code, p);

    const removedPoints: PlottedPoint[] = [];
    for (const p of prevPoints) {
      if (!nextPointMap.has(p.task.code)) {
        removedPoints.push(p);
      }
    }
    const addedPointCodes: string[] = [];
    for (const p of points) {
      if (!prevPointMap.has(p.task.code)) {
        addedPointCodes.push(p.task.code);
      }
    }

    const prevOverflowMap = new Map<string, OverflowCluster>();
    for (const c of prevOverflows) prevOverflowMap.set(c.key, c);
    const nextOverflowMap = new Map<string, OverflowCluster>();
    for (const c of overflows) nextOverflowMap.set(c.key, c);

    const removedOverflows: OverflowCluster[] = [];
    for (const c of prevOverflows) {
      if (!nextOverflowMap.has(c.key)) {
        removedOverflows.push(c);
      }
    }
    const addedOverflowKeys: string[] = [];
    for (const c of overflows) {
      if (!prevOverflowMap.has(c.key)) {
        addedOverflowKeys.push(c.key);
      }
    }

    const token = ++transitionTokenRef.current;

    if (removedPoints.length > 0) {
      setExitingPoints((curr) => {
        const merged = new Map<string, ExitingPointItem>();
        for (const item of curr) {
          if (!nextPointMap.has(item.point.task.code)) {
            merged.set(item.point.task.code, item);
          }
        }
        for (const point of removedPoints) {
          merged.set(point.task.code, { point, token });
        }
        return Array.from(merged.values());
      });
      const timerId = window.setTimeout(() => {
        transitionTimersRef.current.delete(timerId);
        setExitingPoints((curr) => curr.filter((item) => item.token !== token));
      }, POINT_EXIT_MS);
      transitionTimersRef.current.add(timerId);
    } else {
      setExitingPoints((curr) => {
        const filtered = curr.filter(
          (item) => !nextPointMap.has(item.point.task.code)
        );
        return filtered.length === curr.length ? curr : filtered;
      });
    }

    if (addedPointCodes.length > 0) {
      setEnteringCodes((curr) => {
        const next = new Map(curr);
        for (const code of addedPointCodes) {
          next.set(code, token);
        }
        return next;
      });
      const timerId = window.setTimeout(() => {
        transitionTimersRef.current.delete(timerId);
        setEnteringCodes((curr) => {
          let changed = false;
          const next = new Map(curr);
          for (const [code, entryToken] of curr) {
            if (entryToken === token) {
              next.delete(code);
              changed = true;
            }
          }
          return changed ? next : curr;
        });
      }, POINT_ENTER_MS);
      transitionTimersRef.current.add(timerId);
    }

    if (removedOverflows.length > 0) {
      setExitingOverflows((curr) => {
        const merged = new Map<string, ExitingOverflowItem>();
        for (const item of curr) {
          if (!nextOverflowMap.has(item.cluster.key)) {
            merged.set(item.cluster.key, item);
          }
        }
        for (const cluster of removedOverflows) {
          merged.set(cluster.key, { cluster, token });
        }
        return Array.from(merged.values());
      });
      const timerId = window.setTimeout(() => {
        transitionTimersRef.current.delete(timerId);
        setExitingOverflows((curr) =>
          curr.filter((item) => item.token !== token)
        );
      }, POINT_EXIT_MS);
      transitionTimersRef.current.add(timerId);
    } else {
      setExitingOverflows((curr) => {
        const filtered = curr.filter(
          (item) => !nextOverflowMap.has(item.cluster.key)
        );
        return filtered.length === curr.length ? curr : filtered;
      });
    }

    if (addedOverflowKeys.length > 0) {
      setEnteringOverflowKeys((curr) => {
        const next = new Map(curr);
        for (const key of addedOverflowKeys) {
          next.set(key, token);
        }
        return next;
      });
      const timerId = window.setTimeout(() => {
        transitionTimersRef.current.delete(timerId);
        setEnteringOverflowKeys((curr) => {
          let changed = false;
          const next = new Map(curr);
          for (const [key, entryToken] of curr) {
            if (entryToken === token) {
              next.delete(key);
              changed = true;
            }
          }
          return changed ? next : curr;
        });
      }, POINT_ENTER_MS);
      transitionTimersRef.current.add(timerId);
    }
  }, [points, overflows]);

  const visibleExitingPoints = useMemo(
    () =>
      dragState
        ? []
        : exitingPoints.filter((item) => !pointsByCode.has(item.point.task.code)),
    [dragState, exitingPoints, pointsByCode]
  );

  const visibleExitingOverflows = useMemo(
    () =>
      dragState
        ? []
        : exitingOverflows.filter(
            (item) => !overflowsByKey.has(item.cluster.key)
          ),
    [dragState, exitingOverflows, overflowsByKey]
  );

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

  const listScope = useMemo<MatrixListScope | null>(() => {
    if (!listSelection) return null;
    if (listSelection.kind === "quadrant") {
      const q = listSelection.quadrant;
      return {
        badge: QUADRANT_CONFIG[q].roman,
        title: getQuadrantLabel(q, locale),
        tasks: grouped[q],
      };
    }
    const cellTasks = visibleTasks
      .filter(
        (item) =>
          item.priority === listSelection.priority &&
          item.urgency === listSelection.urgency
      )
      .sort((a, b) => a.code.localeCompare(b.code));
    return {
      badge: QUADRANT_CONFIG[listSelection.quadrant].roman,
      title: t("matrix.cellListTitle", {
        priority: PRIORITY_META[listSelection.priority].label,
        urgency: getUrgencyLabel(listSelection.urgency, locale),
      }),
      tasks: cellTasks,
    };
  }, [listSelection, grouped, visibleTasks, locale, t]);

  return (
    <div className="flex flex-1 min-h-0 flex-col bg-surface">
      {/* Type color legend (click to highlight) */}
      <div className="flex shrink-0 items-center justify-end gap-0.5 px-3 pt-2 sm:px-6">
        {TASK_TYPES.map((type) => {
          const active = highlightedTypes.has(type);
          const count = visibleTasks.filter((item) => item.type === type).length;
          return (
            <button
              key={type}
              type="button"
              aria-pressed={active}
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
              <span>{getTaskTypeLabel(type, locale)}</span>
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
                  setListSelection({ kind: "quadrant", quadrant: q });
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
                    setListSelection({ kind: "quadrant", quadrant: q });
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
                    {getQuadrantLabel(q, locale)}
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
            {t("matrix.axisImportance")}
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
            {t("matrix.axisUrgency")}
          </span>

          {/* Exiting Scatter Points & Overflow Pills (non-interactive fade-out layer) */}
          {(visibleExitingPoints.length > 0 ||
            visibleExitingOverflows.length > 0) && (
            <div
              aria-hidden="true"
              className="pointer-events-none absolute inset-0 z-10 select-none"
            >
              {visibleExitingPoints.map(({ point }) => {
                const { task } = point;
                const projectColor = projectsById[task.projectId]?.color;
                const isDone = task.bucket === "done";
                const colorClass = isDone
                  ? "text-fg-subtle"
                  : (TYPE_GLYPH_COLOR[task.type] ?? "text-fg-muted");
                const isDimmed =
                  (highlightedBuckets.size > 0 &&
                    !highlightedBuckets.has(task.bucket)) ||
                  (highlightedTypes.size > 0 &&
                    !highlightedTypes.has(task.type));

                return (
                  <div
                    key={`exit-point-${task.code}`}
                    style={{ left: `${point.x}%`, top: `${point.y}%` }}
                    className="absolute -translate-x-1/2 -translate-y-1/2"
                  >
                    <div className="wlp-point-exit">
                      <span
                        className={cn(
                          "relative flex h-6 w-6 items-center justify-center rounded-full",
                          isDimmed
                            ? "opacity-20"
                            : isDone
                              ? "opacity-45"
                              : "opacity-100"
                        )}
                      >
                        {projectColor && (
                          <span
                            aria-hidden="true"
                            data-done={isDone ? "true" : undefined}
                            style={
                              {
                                "--wlp-project-color": projectColor,
                              } as CSSProperties
                            }
                            className="wlp-point-project-glow pointer-events-none absolute -inset-1.5 rounded-full"
                          />
                        )}
                        <StatusGlyph
                          bucket={task.bucket}
                          size={11}
                          colorClass={colorClass}
                          className={cn(
                            "relative",
                            (task.bucket === "ready" ||
                              task.bucket === "watch") &&
                              "bg-surface"
                          )}
                        />
                      </span>
                    </div>
                  </div>
                );
              })}

              {visibleExitingOverflows.map(({ cluster }) => {
                const hasMatchingTask =
                  (highlightedBuckets.size === 0 ||
                    cluster.tasks.some((item) =>
                      highlightedBuckets.has(item.bucket)
                    )) &&
                  (highlightedTypes.size === 0 ||
                    cluster.tasks.some((item) =>
                      highlightedTypes.has(item.type)
                    ));

                return (
                  <div
                    key={`exit-overflow-${cluster.key}`}
                    style={{ left: `${cluster.x}%`, top: `${cluster.y}%` }}
                    className="absolute -translate-x-1/2 -translate-y-1/2"
                  >
                    <div className="wlp-point-exit">
                      <span
                        className={cn(
                          "inline-flex h-5 min-w-6 items-center justify-center rounded-full border border-line-strong bg-surface-elevated px-1.5 font-mono text-[10px] font-medium text-fg-secondary shadow-[var(--wlp-shadow-xs)] tabular-nums",
                          !hasMatchingTask && "opacity-25"
                        )}
                      >
                        +{cluster.overflowCount}
                      </span>
                    </div>
                  </div>
                );
              })}
            </div>
          )}

          {/* Scatter Points (Shape = Status, Color = Type, Glow = Project) */}
          {points.map((point) => {
            const { task } = point;
            const projectColor = projectsById[task.projectId]?.color;
            const isDragging =
              dragState?.moved && dragState.code === task.code;
            const x = isDragging ? dragState.xPct : point.x;
            const y = isDragging ? dragState.yPct : point.y;
            const isHovered = hoveredCode === task.code;
            const isSelected = selectedCode === task.code;
            const isActive = isDragging || isHovered || isSelected;
            const showDragPill = isDragging;
            const isEntering = !dragState && enteringCodes.has(task.code);
            const displayBucket =
              isDragging && dragState.overDockBucket
                ? dragState.overDockBucket
                : task.bucket;
            const isDone = displayBucket === "done";
            const colorClass = isDone
              ? "text-fg-subtle"
              : (TYPE_GLYPH_COLOR[task.type] ?? "text-fg-muted");

            const activeShadow = isActive
              ? projectColor
                ? `0 0 0 3px color-mix(in srgb, ${projectColor} var(--wlp-project-glow-ring-mix), transparent), 0 0 12px 1px color-mix(in srgb, ${projectColor} 45%, transparent)`
                : "0 0 0 4px var(--wlp-point-halo)"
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
                      ? "z-30 transition-[left,top] duration-200"
                      : isSelected
                        ? "z-20 transition-[left,top] duration-200"
                        : "z-10 transition-[left,top] duration-300 ease-out"
                )}
              >
                {/* Live Drag Pill */}
                {showDragPill && (
                  <div className="pointer-events-none absolute bottom-full left-1/2 mb-1.5 -translate-x-1/2 whitespace-nowrap rounded border border-line bg-tooltip px-1.5 py-0.5 font-mono text-[10px] font-medium text-tooltip-foreground shadow-[var(--wlp-shadow-xs)]">
                    {dragState.overDockBucket
                      ? `${task.code} → ${getBucketLabel(dragState.overDockBucket, locale)}`
                      : dragTargetPriority && dragTargetUrgency
                        ? `${task.code} · ${PRIORITY_META[dragTargetPriority].label} ${getUrgencyLabel(dragTargetUrgency, locale)}`
                        : task.code}
                  </div>
                )}

                <div className={isEntering ? "wlp-point-enter" : undefined}>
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
                      setHoveredCode((curr) =>
                        curr === task.code ? null : curr
                      )
                    }
                    onMouseEnter={() => setHoveredCode(task.code)}
                    onMouseLeave={() =>
                      setHoveredCode((curr) =>
                        curr === task.code ? null : curr
                      )
                    }
                    onDoubleClick={(e) => {
                      e.stopPropagation();
                      onSelectTask(task);
                    }}
                    onContextMenu={(e) => {
                      e.preventDefault();
                      e.stopPropagation();
                      setListSelection({
                        kind: "quadrant",
                        quadrant: point.quadrant,
                      });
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
                    {projectColor && (
                      <span
                        aria-hidden="true"
                        data-active={isActive ? "true" : undefined}
                        data-done={isDone && !isActive ? "true" : undefined}
                        style={
                          {
                            "--wlp-project-color": projectColor,
                          } as CSSProperties
                        }
                        className="wlp-point-project-glow pointer-events-none absolute -inset-1.5 rounded-full"
                      />
                    )}
                    <StatusGlyph
                      bucket={displayBucket}
                      size={11}
                      colorClass={colorClass}
                      style={
                        activeShadow ? { boxShadow: activeShadow } : undefined
                      }
                      className={cn(
                        "relative transition-transform duration-200",
                        (displayBucket === "ready" ||
                          displayBucket === "watch") &&
                          "bg-surface",
                        isActive && "scale-135"
                      )}
                    />
                  </button>
                </div>
              </div>
            );
          })}

          {/* Cell Overflow +N Pills (when >12 tasks share one (priority, urgency) cell) */}
          {overflows.map((cluster) => {
            const isEntering =
              !dragState && enteringOverflowKeys.has(cluster.key);
            const hasMatchingTask =
              (highlightedBuckets.size === 0 ||
                cluster.tasks.some((item) =>
                  highlightedBuckets.has(item.bucket)
                )) &&
              (highlightedTypes.size === 0 ||
                cluster.tasks.some((item) => highlightedTypes.has(item.type)));

            return (
              <div
                key={`overflow-${cluster.key}`}
                style={{ left: `${cluster.x}%`, top: `${cluster.y}%` }}
                className="absolute z-15 -translate-x-1/2 -translate-y-1/2 transition-[left,top] duration-300 ease-out"
              >
                <div className={isEntering ? "wlp-point-enter" : undefined}>
                  <button
                    type="button"
                    aria-label={t("matrix.moreTasksAria", {
                      count: cluster.overflowCount,
                    })}
                    onClick={(e) => {
                      e.stopPropagation();
                      setListSelection({
                        kind: "cell",
                        key: cluster.key,
                        priority: cluster.priority,
                        urgency: cluster.urgency,
                        quadrant: cluster.quadrant,
                      });
                    }}
                    className={cn(
                      "inline-flex h-5 min-w-6 items-center justify-center rounded-full border border-line-strong bg-surface-elevated px-1.5 font-mono text-[10px] font-medium text-fg-secondary shadow-[var(--wlp-shadow-xs)] transition-colors hover:bg-surface-hover hover:text-fg focus:outline-none focus-visible:ring-2 focus-visible:ring-fg-muted cursor-pointer tabular-nums",
                      !hasMatchingTask && "opacity-25"
                    )}
                  >
                    +{cluster.overflowCount}
                  </button>
                </div>
              </div>
            );
          })}

          {/* Floating Hover / Selected Detail Card (viewport-clamped) */}
          {floatPoint && <MatrixHoverCard point={floatPoint} />}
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

      {/* Quadrant / Cell Detail List Dialog */}
      <QuadrantListDialog
        scope={listScope}
        projectsById={projectsById}
        onClose={() => setListSelection(null)}
        onSelectTask={onSelectTask}
      />
    </div>
  );
}
