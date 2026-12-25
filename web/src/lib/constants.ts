import type { Bucket, Priority, Quadrant, Task, TaskType, Urgency } from "./types";

export const BUCKETS: Bucket[] = [
  "in_progress",
  "ready",
  "watch",
  "needs_decision",
  "done",
];

export const PRIORITIES: Priority[] = ["P0", "P1", "P2", "P3"];

export const URGENCIES: Urgency[] = ["urgent", "soon", "normal", "none"];

export const TASK_TYPES: TaskType[] = ["feature", "bug", "debt", "decision"];

export const PROJECT_COLORS = [
  "#52525B",
  "#0284C7",
  "#059669",
  "#7C3AED",
  "#D97706",
  "#E11D48",
  "#0D9488",
  "#4F46E5",
];

export const BUCKET_META: Record<
  Bucket,
  {
    dot: string;
    text: string;
  }
> = {
  in_progress: {
    dot: "bg-type-feature/85",
    text: "text-fg-secondary",
  },
  ready: {
    dot: "bg-type-debt/85",
    text: "text-fg-secondary",
  },
  watch: {
    dot: "bg-type-decision/85",
    text: "text-fg-secondary",
  },
  needs_decision: {
    dot: "bg-warning/85",
    text: "text-fg-secondary",
  },
  done: {
    dot: "bg-fg-subtle",
    text: "text-fg-muted",
  },
};

export const PRIORITY_META: Record<
  Priority,
  {
    label: string;
    text: string;
    dot: string;
  }
> = {
  P0: {
    label: "P0",
    text: "text-danger font-semibold",
    dot: "bg-danger/85",
  },
  P1: {
    label: "P1",
    text: "text-fg font-semibold",
    dot: "bg-fg",
  },
  P2: {
    label: "P2",
    text: "text-fg-muted font-medium",
    dot: "bg-fg-muted",
  },
  P3: {
    label: "P3",
    text: "text-fg-subtle font-normal",
    dot: "bg-fg-subtle",
  },
};

export const URGENCY_META: Record<
  Urgency,
  {
    dot: string;
    text: string;
  }
> = {
  urgent: {
    dot: "bg-danger/85",
    text: "text-danger",
  },
  soon: {
    dot: "bg-warning/80",
    text: "text-warning",
  },
  normal: {
    dot: "bg-fg-subtle",
    text: "text-fg-muted",
  },
  none: {
    dot: "bg-fg-subtle/60",
    text: "text-fg-subtle",
  },
};

export const TASK_TYPE_META: Record<
  TaskType,
  {
    color: string;
  }
> = {
  feature: { color: "text-type-feature" },
  bug: { color: "text-type-bug" },
  debt: { color: "text-type-debt" },
  decision: { color: "text-type-decision" },
};

export const QUADRANT_META: Record<
  Quadrant,
  {
    code: Quadrant;
    text: string;
  }
> = {
  Q1: {
    code: "Q1",
    text: "text-fg font-medium",
  },
  Q2: {
    code: "Q2",
    text: "text-fg-muted",
  },
  Q3: {
    code: "Q3",
    text: "text-fg-muted",
  },
  Q4: {
    code: "Q4",
    text: "text-fg-muted",
  },
};

export function computeQuadrant(priority: Priority, urgency: Urgency): Quadrant {
  const important = priority === "P0" || priority === "P1";
  const urgent = urgency === "urgent" || urgency === "soon";
  if (important && urgent) return "Q1";
  if (important && !urgent) return "Q2";
  if (!important && urgent) return "Q3";
  return "Q4";
}

export function getTaskQuadrant(task: Task): Quadrant {
  return task.quadrant ?? computeQuadrant(task.priority, task.urgency);
}
