import { getTaskQuadrant } from "../../lib/constants";
import type { Bucket, Priority, Quadrant, Task, Urgency } from "../../lib/types";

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

export const URGENCY_BOUNDS: Record<Urgency, { min: number; max: number }> = {
  none: { min: 4.5, max: 22.5 },
  normal: { min: 27.5, max: 46.5 },
  soon: { min: 53.5, max: 72.5 },
  urgent: { min: 77.5, max: 95.5 },
};

export const PRIORITY_BOUNDS: Record<Priority, { min: number; max: number }> = {
  P0: { min: 8.5, max: 22.5 },
  P1: { min: 27.5, max: 46.5 },
  P2: { min: 53.5, max: 72.5 },
  P3: { min: 77.5, max: 91.5 },
};

export const DOT_SEPARATION_X = 3.2;
export const DOT_SEPARATION_Y = 3.8;
export const OVERFLOW_SEPARATION_X = 4.4;
export const OVERFLOW_SEPARATION_Y = 4.4;

const ANCHOR_INSET_RATIO = 0.16;
const OVERFLOW_CORNER_INSET = 1.2;
const RELAXATION_PASSES = 8;
const GOLDEN_ANGLE = 2.399963229728653;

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

function fnv1a32(input: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < input.length; i++) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0;
}

function splitmix32Next(state: number): [number, number] {
  const nextState = (state + 0x9e3779b9) >>> 0;
  let z = nextState;
  z = Math.imul(z ^ (z >>> 16), 0x85ebca6b) >>> 0;
  z = Math.imul(z ^ (z >>> 13), 0xc2b2ae35) >>> 0;
  const out = (z ^ (z >>> 16)) >>> 0;
  return [out, nextState];
}

export function computeTaskCellAnchor(
  task: Pick<Task, "projectId" | "id" | "code" | "priority" | "urgency">
): { x: number; y: number } {
  const xBounds = URGENCY_BOUNDS[task.urgency];
  const yBounds = PRIORITY_BOUNDS[task.priority];
  const xSpan = xBounds.max - xBounds.min;
  const ySpan = yBounds.max - yBounds.min;
  const xInset = xSpan * ANCHOR_INSET_RATIO;
  const yInset = ySpan * ANCHOR_INSET_RATIO;

  const seed = `${task.projectId}:${task.id || task.code}`;
  const hash = fnv1a32(seed);
  const [r1, s1] = splitmix32Next(hash);
  const [r2] = splitmix32Next(s1);
  const u = r1 / 0x100000000;
  const v = r2 / 0x100000000;

  return {
    x: clamp(xBounds.min + xInset + u * (xSpan - xInset * 2), xBounds.min, xBounds.max),
    y: clamp(yBounds.min + yInset + v * (ySpan - yInset * 2), yBounds.min, yBounds.max),
  };
}

export function computeCellOverflowAnchor(
  priority: Priority,
  urgency: Urgency,
  quadrant: Quadrant
): { x: number; y: number } {
  const xBounds = URGENCY_BOUNDS[urgency];
  const yBounds = PRIORITY_BOUNDS[priority];
  // Place +N toward the inner corner of the quadrant so it never collides with outer quadrant badges.
  const isLeftQuadrant = quadrant === "Q2" || quadrant === "Q4";
  const isTopQuadrant = quadrant === "Q1" || quadrant === "Q2";

  const x = isLeftQuadrant
    ? xBounds.max - OVERFLOW_CORNER_INSET
    : xBounds.min + OVERFLOW_CORNER_INSET;
  const y = isTopQuadrant
    ? yBounds.max - OVERFLOW_CORNER_INSET
    : yBounds.min + OVERFLOW_CORNER_INSET;

  return {
    x: clamp(x, xBounds.min, xBounds.max),
    y: clamp(y, yBounds.min, yBounds.max),
  };
}

function relaxCellNodes(
  nodes: Array<{ x: number; y: number }>,
  xBounds: { min: number; max: number },
  yBounds: { min: number; max: number },
  overflowAnchor: { x: number; y: number } | null
): void {
  const centerX = (xBounds.min + xBounds.max) * 0.5;
  const centerY = (yBounds.min + yBounds.max) * 0.5;

  for (let pass = 0; pass < RELAXATION_PASSES; pass++) {
    for (let i = 0; i < nodes.length; i++) {
      for (let j = i + 1; j < nodes.length; j++) {
        const a = nodes[i];
        const b = nodes[j];
        const dx = b.x - a.x;
        const dy = b.y - a.y;
        const nx = dx / DOT_SEPARATION_X;
        const ny = dy / DOT_SEPARATION_Y;
        const dist = Math.hypot(nx, ny);

        if (dist < 1) {
          let ux: number;
          let uy: number;
          let push: number;

          if (dist < 1e-6) {
            const angle = (i * 11 + j * 23 + pass * 7) * GOLDEN_ANGLE;
            ux = Math.cos(angle);
            uy = Math.sin(angle);
            push = 0.55;
          } else {
            ux = nx / dist;
            uy = ny / dist;
            push = (1 - dist) * 0.55;
          }

          const shiftX = ux * push * DOT_SEPARATION_X;
          const shiftY = uy * push * DOT_SEPARATION_Y;
          const targetAx = a.x - shiftX;
          const targetAy = a.y - shiftY;
          const targetBx = b.x + shiftX;
          const targetBy = b.y + shiftY;

          a.x = clamp(targetAx, xBounds.min, xBounds.max);
          a.y = clamp(targetAy, yBounds.min, yBounds.max);
          b.x = clamp(targetBx, xBounds.min, xBounds.max);
          b.y = clamp(targetBy, yBounds.min, yBounds.max);

          const residualAx = a.x - targetAx;
          const residualAy = a.y - targetAy;
          const residualBx = b.x - targetBx;
          const residualBy = b.y - targetBy;
          if (residualAx !== 0 || residualAy !== 0) {
            b.x = clamp(b.x + residualAx, xBounds.min, xBounds.max);
            b.y = clamp(b.y + residualAy, yBounds.min, yBounds.max);
          }
          if (residualBx !== 0 || residualBy !== 0) {
            a.x = clamp(a.x + residualBx, xBounds.min, xBounds.max);
            a.y = clamp(a.y + residualBy, yBounds.min, yBounds.max);
          }
        }
      }
    }

    if (overflowAnchor) {
      for (let i = 0; i < nodes.length; i++) {
        const node = nodes[i];
        const dx = node.x - overflowAnchor.x;
        const dy = node.y - overflowAnchor.y;
        const nx = dx / OVERFLOW_SEPARATION_X;
        const ny = dy / OVERFLOW_SEPARATION_Y;
        const dist = Math.hypot(nx, ny);

        if (dist < 1) {
          let ux: number;
          let uy: number;
          let push: number;

          if (dist < 1e-6) {
            const toCenterX = (centerX - overflowAnchor.x) / OVERFLOW_SEPARATION_X;
            const toCenterY = (centerY - overflowAnchor.y) / OVERFLOW_SEPARATION_Y;
            const toCenterDist = Math.hypot(toCenterX, toCenterY);
            if (toCenterDist > 1e-6) {
              ux = toCenterX / toCenterDist;
              uy = toCenterY / toCenterDist;
            } else {
              const angle = (i * 17 + pass * 13) * GOLDEN_ANGLE;
              ux = Math.cos(angle);
              uy = Math.sin(angle);
            }
            push = 1.05;
          } else {
            ux = nx / dist;
            uy = ny / dist;
            push = (1 - dist) * 1.05;
          }

          node.x = clamp(
            node.x + ux * push * OVERFLOW_SEPARATION_X,
            xBounds.min,
            xBounds.max
          );
          node.y = clamp(
            node.y + uy * push * OVERFLOW_SEPARATION_Y,
            yBounds.min,
            yBounds.max
          );
        }
      }
    }
  }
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
        a.code.localeCompare(b.code) ||
        a.projectId.localeCompare(b.projectId) ||
        (a.id ?? "").localeCompare(b.id ?? "")
    );

    const hasOverflow = sorted.length > MAX_VISIBLE_DOTS_PER_CELL;
    const dotLimit = hasOverflow
      ? MAX_VISIBLE_DOTS_PER_CELL - 1
      : sorted.length;

    const sample = sorted[0];
    const cellQuadrant = getTaskQuadrant(sample);
    const xBounds = URGENCY_BOUNDS[sample.urgency];
    const yBounds = PRIORITY_BOUNDS[sample.priority];

    const overflowAnchor = hasOverflow
      ? computeCellOverflowAnchor(sample.priority, sample.urgency, cellQuadrant)
      : null;

    const nodes = sorted.slice(0, dotLimit).map((task) => ({
      task,
      quadrant: getTaskQuadrant(task),
      ...computeTaskCellAnchor(task),
    }));

    if (nodes.length > 1 || overflowAnchor !== null) {
      relaxCellNodes(nodes, xBounds, yBounds, overflowAnchor);
    }

    for (const node of nodes) {
      points.push({
        task: node.task,
        quadrant: node.quadrant,
        x: node.x,
        y: node.y,
      });
    }

    if (hasOverflow && overflowAnchor) {
      overflows.push({
        key,
        priority: sample.priority,
        urgency: sample.urgency,
        quadrant: cellQuadrant,
        x: overflowAnchor.x,
        y: overflowAnchor.y,
        overflowCount: sorted.length - dotLimit,
        tasks: sorted,
      });
    }
  }

  return { points, overflows };
}
