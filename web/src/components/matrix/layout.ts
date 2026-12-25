import { getTaskQuadrant } from "@/lib/constants";
import type { Bucket, Priority, Quadrant, Task, Urgency } from "@/lib/types";

export const MAX_VISIBLE_DOTS_PER_CELL = 12;

export interface QuadrantConfig {
  quadrant: Quadrant;
  roman: string;
  primary?: boolean;
}

export const QUADRANT_CONFIG: Record<Quadrant, QuadrantConfig> = {
  Q2: { quadrant: "Q2", roman: "II" },
  Q1: { quadrant: "Q1", roman: "I", primary: true },
  Q4: { quadrant: "Q4", roman: "III" },
  Q3: { quadrant: "Q3", roman: "IV" },
};

export const URGENCY_X: Record<Urgency, number> = {
  none: 13.5,
  normal: 37.5,
  soon: 62.5,
  urgent: 86.5,
};

export const PRIORITY_Y: Record<Priority, number> = {
  P0: 14.5,
  P1: 37.5,
  P2: 62.5,
  P3: 85.5,
};

const URGENCY_BOUNDS: Record<Urgency, { min: number; max: number }> = {
  none: { min: 4.5, max: 22.5 },
  normal: { min: 27.5, max: 46.5 },
  soon: { min: 53.5, max: 72.5 },
  urgent: { min: 77.5, max: 95.5 },
};

const PRIORITY_BOUNDS: Record<Priority, { min: number; max: number }> = {
  P0: { min: 8.5, max: 22.5 },
  P1: { min: 27.5, max: 46.5 },
  P2: { min: 53.5, max: 72.5 },
  P3: { min: 77.5, max: 91.5 },
};

export const PRIORITY_RANK: Record<Priority, number> = {
  P0: 0,
  P1: 1,
  P2: 2,
  P3: 3,
};

export const URGENCY_RANK: Record<Urgency, number> = {
  urgent: 0,
  soon: 1,
  normal: 2,
  none: 3,
};

export const BUCKET_ACTION_RANK: Record<Bucket, number> = {
  in_progress: 0,
  watch: 1,
  needs_decision: 2,
  ready: 3,
  done: 4,
};

export interface PlottedPoint {
  task: Task;
  x: number;
  y: number;
  quadrant: Quadrant;
}

export interface OverflowCluster {
  key: string;
  priority: Priority;
  urgency: Urgency;
  quadrant: Quadrant;
  x: number;
  y: number;
  overflowCount: number;
  tasks: Task[];
}

export function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

export function xPctToUrgency(xPct: number): Urgency {
  if (xPct < 25) return "none";
  if (xPct < 50) return "normal";
  if (xPct < 75) return "soon";
  return "urgent";
}

export function yPctToPriority(yPct: number): Priority {
  if (yPct < 25) return "P0";
  if (yPct < 50) return "P1";
  if (yPct < 75) return "P2";
  return "P3";
}

export function pctToQuadrant(xPct: number, yPct: number): Quadrant {
  const right = xPct >= 50;
  const top = yPct < 50;
  if (top && right) return "Q1";
  if (top && !right) return "Q2";
  if (!top && right) return "Q3";
  return "Q4";
}

function spiralPosition(
  idx: number,
  priority: Priority,
  urgency: Urgency
): { x: number; y: number } {
  const baseX = URGENCY_X[urgency];
  const baseY = PRIORITY_Y[priority];
  const xBounds = URGENCY_BOUNDS[urgency];
  const yBounds = PRIORITY_BOUNDS[priority];

  let dx = 0;
  let dy = 0;
  if (idx > 0) {
    const angle = idx * 2.399963229728653;
    const radius = Math.min(2.4 + Math.sqrt(idx) * 2.05, 8.2);
    dx = Math.cos(angle) * radius * 0.92;
    dy = Math.sin(angle) * radius * 0.96;
  }

  return {
    x: clamp(baseX + dx, xBounds.min, xBounds.max),
    y: clamp(baseY + dy, yBounds.min, yBounds.max),
  };
}

export function computeMatrixLayout(visibleTasks: Task[]): {
  points: PlottedPoint[];
  overflows: OverflowCluster[];
} {
  const cellGroups = new Map<string, Task[]>();
  for (const task of visibleTasks) {
    const key = `${task.urgency}__${task.priority}`;
    const list = cellGroups.get(key);
    if (list) list.push(task);
    else cellGroups.set(key, [task]);
  }

  const points: PlottedPoint[] = [];
  const overflows: OverflowCluster[] = [];

  for (const [key, group] of cellGroups.entries()) {
    const sorted = [...group].sort(
      (a, b) =>
        BUCKET_ACTION_RANK[a.bucket] - BUCKET_ACTION_RANK[b.bucket] ||
        a.code.localeCompare(b.code)
    );

    const hasOverflow = sorted.length > MAX_VISIBLE_DOTS_PER_CELL;
    const dotLimit = hasOverflow
      ? MAX_VISIBLE_DOTS_PER_CELL - 1
      : sorted.length;

    for (let idx = 0; idx < dotLimit; idx++) {
      const task = sorted[idx];
      const quadrant = getTaskQuadrant(task);
      const pos = spiralPosition(idx, task.priority, task.urgency);
      points.push({
        task,
        quadrant,
        x: pos.x,
        y: pos.y,
      });
    }

    if (hasOverflow) {
      const sample = sorted[0];
      const quadrant = getTaskQuadrant(sample);
      const pos = spiralPosition(
        MAX_VISIBLE_DOTS_PER_CELL - 1,
        sample.priority,
        sample.urgency
      );
      overflows.push({
        key,
        priority: sample.priority,
        urgency: sample.urgency,
        quadrant,
        x: pos.x,
        y: pos.y,
        overflowCount: sorted.length - dotLimit,
        tasks: sorted,
      });
    }
  }

  return { points, overflows };
}
