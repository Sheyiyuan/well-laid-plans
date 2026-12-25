import type * as React from "react";
import { Lock } from "lucide-react";
import {
  BucketPill,
  PriorityPill,
  TaskTypeIcon,
  UrgencyPill,
} from "@/components/TaskIcons";
import type { PlottedPoint } from "./layout";

interface MatrixHoverCardProps {
  point: PlottedPoint;
}

export function MatrixHoverCard({ point }: MatrixHoverCardProps) {
  const leftExpr =
    point.x > 50
      ? `clamp(8px, calc(${point.x}% - var(--hover-card-w) - 14px), calc(100% - var(--hover-card-w) - 8px))`
      : `clamp(8px, calc(${point.x}% + 14px), calc(100% - var(--hover-card-w) - 8px))`;

  const verticalStyle: React.CSSProperties =
    point.y > 55
      ? { bottom: `max(8px, calc(${100 - point.y}% - 12px))` }
      : { top: `max(8px, calc(${point.y}% - 12px))` };

  return (
    <div
      style={{
        left: leftExpr,
        ...verticalStyle,
      }}
      className="pointer-events-none absolute z-50 [--hover-card-w:min(236px,calc(100%-16px))] sm:[--hover-card-w:min(272px,calc(100%-16px))] w-[var(--hover-card-w)] rounded-lg border border-line-strong bg-surface-elevated/95 backdrop-blur-sm px-3.5 py-2.5 shadow-[var(--wlp-shadow-sm)]"
    >
      <div className="flex items-center gap-1.5 text-[11.5px]">
        <span className="font-mono text-fg-muted shrink-0">
          {point.task.code}
        </span>
        <TaskTypeIcon type={point.task.type} className="h-3 w-3 shrink-0" />
        {point.task.isBlocked && (
          <Lock className="h-3 w-3 shrink-0 text-danger" />
        )}
      </div>

      <div className="mt-1 line-clamp-2 text-[13px] font-medium leading-snug text-fg">
        {point.task.title}
      </div>

      <div className="mt-2 flex flex-wrap items-center gap-x-2.5 gap-y-1 text-[11.5px]">
        <BucketPill bucket={point.task.bucket} />
        <PriorityPill priority={point.task.priority} />
        <UrgencyPill urgency={point.task.urgency} />
      </div>

      {point.task.nextAction && (
        <div className="mt-1.5 truncate border-t border-line pt-1.5 text-[11.5px] text-fg-muted">
          {point.task.nextAction}
        </div>
      )}
    </div>
  );
}
