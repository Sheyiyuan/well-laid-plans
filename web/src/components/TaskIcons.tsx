import type * as React from "react";
import { Bug, GitFork, Layers, Wrench } from "lucide-react";
import {
  BUCKET_META,
  PRIORITY_META,
  QUADRANT_META,
  TASK_TYPE_META,
  URGENCY_META,
} from "@/lib/constants";
import { getBucketLabel, getUrgencyLabel, useLocale } from "@/lib/i18n";
import type { Bucket, Priority, Quadrant, TaskType, Urgency } from "@/lib/types";
import { cn } from "@/lib/utils";

export interface StatusGlyphProps {
  bucket: Bucket;
  size?: number;
  colorClass?: string;
  className?: string;
  style?: React.CSSProperties;
}

export function StatusGlyph({
  bucket,
  size = 10,
  colorClass,
  className,
  style,
}: StatusGlyphProps) {
  if (bucket === "done") {
    const doneSize = Math.max(size - 1, 7);
    return (
      <span
        aria-hidden="true"
        style={{ width: doneSize, height: doneSize, ...style }}
        className={cn(
          "inline-block shrink-0 rounded-full bg-fg-subtle align-middle",
          className
        )}
      />
    );
  }

  const tone = colorClass ?? "text-fg-secondary";

  if (bucket === "needs_decision") {
    const diamondSize = Math.max(Math.round(size * 0.8), 7);
    return (
      <span
        aria-hidden="true"
        style={{ width: diamondSize, height: diamondSize, ...style }}
        className={cn(
          "inline-block shrink-0 rotate-45 rounded-[2px] bg-current align-middle",
          tone,
          className
        )}
      />
    );
  }

  if (bucket === "ready") {
    return (
      <span
        aria-hidden="true"
        style={{ width: size, height: size, ...style }}
        className={cn(
          "inline-block shrink-0 rounded-full border-[2px] border-current bg-transparent align-middle",
          tone,
          className
        )}
      />
    );
  }

  if (bucket === "watch") {
    return (
      <span
        aria-hidden="true"
        style={{ width: size, height: size, ...style }}
        className={cn(
          "inline-block shrink-0 rounded-full border-[1.75px] border-dashed border-current bg-transparent align-middle",
          tone,
          className
        )}
      />
    );
  }

  // in_progress: solid circle
  return (
    <span
      aria-hidden="true"
      style={{ width: size, height: size, ...style }}
      className={cn(
        "inline-block shrink-0 rounded-full bg-current align-middle",
        tone,
        className
      )}
    />
  );
}

export function TaskTypeIcon({
  type,
  className,
}: {
  type: TaskType;
  className?: string;
}) {
  const color = TASK_TYPE_META[type]?.color ?? "text-fg-muted";
  const cls = cn("h-3.5 w-3.5 shrink-0", color, className);
  switch (type) {
    case "bug":
      return <Bug className={cls} />;
    case "debt":
      return <Wrench className={cls} />;
    case "decision":
      return <GitFork className={cls} />;
    case "feature":
    default:
      return <Layers className={cls} />;
  }
}

export function BucketPill({
  bucket,
  className,
}: {
  bucket: Bucket;
  className?: string;
}) {
  const [locale] = useLocale();
  const meta = BUCKET_META[bucket];
  return (
    <span
      className={cn(
        "inline-flex items-center gap-1.5 whitespace-nowrap text-[12px] font-normal leading-none",
        meta.text,
        className
      )}
    >
      <StatusGlyph bucket={bucket} size={9} />
      {getBucketLabel(bucket, locale)}
    </span>
  );
}

export function PriorityPill({
  priority,
  className,
}: {
  priority: Priority;
  className?: string;
}) {
  const meta = PRIORITY_META[priority];
  return (
    <span
      className={cn(
        "inline-flex items-center whitespace-nowrap font-mono text-[11.5px] leading-none tracking-tight",
        meta.text,
        className
      )}
    >
      {meta.label}
    </span>
  );
}

export function UrgencyPill({
  urgency,
  className,
}: {
  urgency: Urgency;
  className?: string;
  compact?: boolean;
}) {
  const [locale] = useLocale();
  const meta = URGENCY_META[urgency];
  return (
    <span
      className={cn(
        "inline-flex items-center gap-1.5 whitespace-nowrap text-[12px] leading-none",
        meta.text,
        className
      )}
    >
      <span className={cn("h-1 w-1 rounded-full shrink-0", meta.dot)} />
      {getUrgencyLabel(urgency, locale)}
    </span>
  );
}

export function QuadrantPill({
  quadrant,
  className,
}: {
  quadrant: Quadrant;
  className?: string;
}) {
  const meta = QUADRANT_META[quadrant];
  return (
    <span
      className={cn(
        "inline-flex items-center whitespace-nowrap font-mono text-[11.5px] leading-none",
        meta.text,
        className
      )}
    >
      {meta.code}
    </span>
  );
}
