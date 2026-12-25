import type { Bucket, Priority, Quadrant, Task, TaskType, Urgency } from "./types";

export const BUCKETS: Bucket[] = [
  "in_progress",
  "ready",
  "watch",
  "needs_decision",
  "done",
];

export const ACTIVE_BUCKETS: Bucket[] = [
  "in_progress",
  "ready",
  "watch",
  "needs_decision",
];

export const PRIORITIES: Priority[] = ["P0", "P1", "P2", "P3"];

export const URGENCIES: Urgency[] = ["urgent", "soon", "normal", "none"];

export const QUADRANTS: Quadrant[] = ["Q1", "Q2", "Q3", "Q4"];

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
    label: string;
    dot: string;
    text: string;
  }
> = {
  in_progress: {
    label: "进行中",
    dot: "bg-type-feature/85",
    text: "text-fg-secondary",
  },
  ready: {
    label: "就绪",
    dot: "bg-type-debt/85",
    text: "text-fg-secondary",
  },
  watch: {
    label: "阻塞",
    dot: "bg-type-decision/85",
    text: "text-fg-secondary",
  },
  needs_decision: {
    label: "待决策",
    dot: "bg-warning/85",
    text: "text-fg-secondary",
  },
  done: {
    label: "已完成",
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
    label: string;
    dot: string;
    text: string;
  }
> = {
  urgent: {
    label: "紧急",
    dot: "bg-danger/85",
    text: "text-danger",
  },
  soon: {
    label: "近期",
    dot: "bg-warning/80",
    text: "text-warning",
  },
  normal: {
    label: "常规",
    dot: "bg-fg-subtle",
    text: "text-fg-muted",
  },
  none: {
    label: "无期限",
    dot: "bg-fg-subtle/60",
    text: "text-fg-subtle",
  },
};

export const TASK_TYPE_META: Record<
  TaskType,
  {
    label: string;
    color: string;
  }
> = {
  feature: { label: "Feature", color: "text-type-feature" },
  bug: { label: "Bug", color: "text-type-bug" },
  debt: { label: "Debt", color: "text-type-debt" },
  decision: { label: "Decision", color: "text-type-decision" },
};

export const QUADRANT_META: Record<
  Quadrant,
  {
    code: Quadrant;
    title: string;
    text: string;
  }
> = {
  Q1: {
    code: "Q1",
    title: "Q1 重要 · 紧急",
    text: "text-fg font-medium",
  },
  Q2: {
    code: "Q2",
    title: "Q2 重要 · 不紧急",
    text: "text-fg-muted",
  },
  Q3: {
    code: "Q3",
    title: "Q3 不重要 · 紧急",
    text: "text-fg-muted",
  },
  Q4: {
    code: "Q4",
    title: "Q4 不重要 · 不紧急",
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

export function resolveQuadrantPatch(
  target: Quadrant,
  currentPriority: Priority,
  currentUrgency: Urgency
): { priority: Priority; urgency: Urgency } {
  const wantImportant = target === "Q1" || target === "Q2";
  const wantUrgent = target === "Q1" || target === "Q3";

  const priority: Priority = wantImportant
    ? currentPriority === "P0" || currentPriority === "P1"
      ? currentPriority
      : "P1"
    : currentPriority === "P2" || currentPriority === "P3"
      ? currentPriority
      : "P2";

  const urgency: Urgency = wantUrgent
    ? currentUrgency === "urgent" || currentUrgency === "soon"
      ? currentUrgency
      : "urgent"
    : currentUrgency === "normal" || currentUrgency === "none"
      ? currentUrgency
      : "normal";

  return { priority, urgency };
}

export function formatRelativeTime(iso?: string): string {
  if (!iso) return "";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  const diffMs = Date.now() - date.getTime();
  const diffMin = Math.floor(diffMs / 60000);
  if (diffMin < 1) return "刚刚";
  if (diffMin < 60) return `${diffMin}m`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${diffHr}h`;
  const diffDay = Math.floor(diffHr / 24);
  if (diffDay < 7) return `${diffDay}d`;
  const mm = String(date.getMonth() + 1).padStart(2, "0");
  const dd = String(date.getDate()).padStart(2, "0");
  return `${mm}-${dd}`;
}
