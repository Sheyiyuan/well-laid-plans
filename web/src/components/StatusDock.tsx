import { StatusGlyph } from "@/components/TaskIcons";
import { BUCKET_META, BUCKETS } from "@/lib/constants";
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
  return (
    <div
      role="toolbar"
      aria-label="状态停靠栏"
      className="grid h-11 w-full shrink-0 grid-cols-5 divide-x divide-neutral-200/70 border-t border-neutral-200/70 bg-white select-none"
    >
      {BUCKETS.map((bucket) => {
        const meta = BUCKET_META[bucket];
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
            onClick={() =>
              isDone ? onToggleShowDone() : onToggleBucketHighlight(bucket)
            }
            className={cn(
              "flex h-full w-full items-center justify-center gap-2 px-2 text-[12px] font-medium transition-colors duration-150 cursor-pointer focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-neutral-400",
              isDragOver
                ? "bg-neutral-100 text-neutral-950"
                : isActive
                  ? "bg-neutral-100/80 text-neutral-950"
                  : "text-neutral-500 hover:bg-neutral-50 hover:text-neutral-900"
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
            <span className="hidden sm:inline truncate">{meta.label}</span>
            <span className="font-mono text-[11.5px] text-neutral-400 tabular-nums">
              {count}
            </span>
          </button>
        );
      })}
    </div>
  );
}
