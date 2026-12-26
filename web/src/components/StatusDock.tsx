import { StatusGlyph } from "@/components/TaskIcons";
import { BUCKETS } from "@/lib/constants";
import { getBucketLabel, useI18n } from "@/lib/i18n";
import type { Bucket } from "@/lib/types";
import { cn } from "@/lib/utils";

interface StatusDockProps {
  counts: Record<Bucket, number>;
  highlightedBuckets: Set<Bucket>;
  showDone: boolean;
  dragOverBucket: Bucket | null;
  onToggleBucketHighlight: (bucket: Bucket) => void;
  onToggleShowDone: () => void;
  registerCellRef: (bucket: Bucket, el: HTMLButtonElement | null) => void;
}

export function StatusDock({
  counts,
  highlightedBuckets,
  showDone,
  dragOverBucket,
  onToggleBucketHighlight,
  onToggleShowDone,
  registerCellRef,
}: StatusDockProps) {
  const { locale, t } = useI18n();

  return (
    <div
      role="toolbar"
      aria-label={t("matrix.statusDock")}
      className="grid h-[calc(2.75rem+env(safe-area-inset-bottom))] w-full shrink-0 grid-cols-5 divide-x divide-line border-t border-line bg-surface pb-safe select-none"
    >
      {BUCKETS.map((bucket) => {
        const label = getBucketLabel(bucket, locale);
        const count = counts[bucket] ?? 0;
        const isDone = bucket === "done";
        const isActive = isDone ? showDone : highlightedBuckets.has(bucket);
        const isDragOver = dragOverBucket === bucket;

        return (
          <button
            key={bucket}
            ref={(el) => registerCellRef(bucket, el)}
            type="button"
            aria-pressed={isActive}
            aria-label={`${label} ${count}`}
            onClick={() =>
              isDone ? onToggleShowDone() : onToggleBucketHighlight(bucket)
            }
            className={cn(
              "flex h-full w-full items-center justify-center gap-2 px-2 text-[12px] font-medium transition-colors duration-150 cursor-pointer focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-fg-muted",
              isDragOver
                ? "bg-surface-hover text-fg"
                : isActive
                  ? "bg-surface-hover/85 text-fg"
                  : "text-fg-muted hover:bg-surface-secondary hover:text-fg"
            )}
          >
            <StatusGlyph
              bucket={bucket}
              size={10}
              className={cn(
                "transition-transform duration-150",
                isDragOver && "scale-125"
              )}
            />
            <span className="hidden sm:inline truncate">{label}</span>
            <span className="font-mono text-[11.5px] text-fg-muted tabular-nums">
              {count}
            </span>
          </button>
        );
      })}
    </div>
  );
}
