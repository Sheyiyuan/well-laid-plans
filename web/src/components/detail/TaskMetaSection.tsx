import { useMemo, useState } from "react";
import {
  AlertTriangle,
  Check,
  ExternalLink,
  Globe,
  Link2,
  Lock,
  Plus,
  X,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import { useToast } from "@/components/ui/toast";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { useI18n } from "@/lib/i18n";
import type { ExternalRef, Task, UpdateTaskInput } from "@/lib/types";
import { cn } from "@/lib/utils";

function isSafeExternalUrl(raw: string): boolean {
  const trimmed = raw.trim();
  if (!trimmed) return false;
  try {
    const parsed = new URL(trimmed);
    return (
      parsed.protocol === "http:" ||
      parsed.protocol === "https:" ||
      parsed.protocol === "mailto:"
    );
  } catch {
    return false;
  }
}

interface TaskMetaSectionProps {
  task: Task;
  allTasks: Task[];
  epic: string;
  onChangeEpic: (value: string) => void;
  onSaveEpic: () => void;
  onPatchField: (patch: UpdateTaskInput) => Promise<unknown>;
}

export function TaskMetaSection({
  task,
  allTasks,
  epic,
  onChangeEpic,
  onSaveEpic,
  onPatchField,
}: TaskMetaSectionProps) {
  const toast = useToast();
  const { t } = useI18n();
  const [tagInput, setTagInput] = useState("");
  const [depSearch, setDepSearch] = useState("");
  const [refLabel, setRefLabel] = useState("");
  const [refUrl, setRefUrl] = useState("");
  const [refPopoverOpen, setRefPopoverOpen] = useState(false);

  const candidateDeps = useMemo(() => {
    const q = depSearch.trim().toLowerCase();
    return allTasks.filter((item) => {
      if (item.code === task.code) return false;
      if (!q) return true;
      return (
        item.code.toLowerCase().includes(q) ||
        item.title.toLowerCase().includes(q)
      );
    });
  }, [allTasks, task.code, depSearch]);

  function handleAddTag(e: React.KeyboardEvent<HTMLInputElement>) {
    if (e.key !== "Enter") return;
    e.preventDefault();
    const cleaned = tagInput.trim().replace(/^#/, "");
    if (!cleaned || task.tags.includes(cleaned)) {
      setTagInput("");
      return;
    }
    setTagInput("");
    void onPatchField({ tags: [...task.tags, cleaned] });
  }

  function handleRemoveTag(tag: string) {
    void onPatchField({ tags: task.tags.filter((item) => item !== tag) });
  }

  function handleToggleDep(depCode: string) {
    const exists = task.dependsOn.includes(depCode);
    const next = exists
      ? task.dependsOn.filter((c) => c !== depCode)
      : [...task.dependsOn, depCode];
    void onPatchField({ dependsOn: next });
  }

  function handleAddRef(e: React.FormEvent) {
    e.preventDefault();
    const trimmedUrl = refUrl.trim();
    const label = refLabel.trim() || trimmedUrl;
    if (!label) return;
    if (trimmedUrl && !isSafeExternalUrl(trimmedUrl)) {
      toast.error(t("detail.invalidUrlError"));
      return;
    }
    const newRef: ExternalRef = {
      label,
      url: trimmedUrl || undefined,
    };
    setRefLabel("");
    setRefUrl("");
    setRefPopoverOpen(false);
    void onPatchField({ externalRefs: [...task.externalRefs, newRef] });
  }

  function handleRemoveRef(index: number) {
    const next = task.externalRefs.filter((_, idx) => idx !== index);
    void onPatchField({ externalRefs: next });
  }

  return (
    <div className="divide-y divide-line border-y border-line">
      {/* Epic */}
      <div className="flex items-center gap-3 py-2">
        <span className="w-16 shrink-0 text-[12px] text-fg-muted">
          {t("detail.epic")}
        </span>
        <input
          type="text"
          value={epic}
          onChange={(e) => onChangeEpic(e.target.value)}
          onBlur={onSaveEpic}
          onKeyDown={(e) => {
            if (e.key === "Enter") e.currentTarget.blur();
          }}
          placeholder="—"
          className="h-6.5 flex-1 rounded-md bg-transparent px-1.5 text-[12.5px] text-fg placeholder:text-fg-subtle hover:bg-surface-hover/60 focus:bg-surface-hover/60 focus:outline-none"
        />
      </div>

      {/* Tags */}
      <div className="flex items-start gap-3 py-2">
        <span className="w-16 shrink-0 pt-0.5 text-[12px] text-fg-muted">
          {t("detail.tags")}
        </span>
        <div className="flex flex-1 flex-wrap items-center gap-x-2.5 gap-y-1">
          {task.tags.map((tag) => (
            <span
              key={tag}
              className="inline-flex items-center gap-1 text-[12px] text-fg-secondary"
            >
              <span>#{tag}</span>
              <button
                type="button"
                onClick={() => handleRemoveTag(tag)}
                aria-label={t("detail.removeTagAria", { tag })}
                className="text-fg-subtle hover:text-fg cursor-pointer"
              >
                <X className="h-2.5 w-2.5" />
              </button>
            </span>
          ))}
          <input
            type="text"
            value={tagInput}
            onChange={(e) => setTagInput(e.target.value)}
            onKeyDown={handleAddTag}
            placeholder={t("detail.addTagPlaceholder")}
            className="h-6 w-20 rounded-md bg-transparent px-1 text-[12px] text-fg placeholder:text-fg-subtle focus:bg-surface-hover/60 focus:outline-none"
          />
        </div>
      </div>

      {/* Dependencies (Internal Tasks + External Blockers) */}
      <div className="flex items-start gap-3 py-2">
        <span className="w-16 shrink-0 pt-0.5 text-[12px] text-fg-muted">
          {t("detail.dependencies")}
        </span>
        <div className="flex flex-1 flex-wrap items-center gap-2">
          {task.dependsOn.map((dep) => {
            const depUpper = dep.toUpperCase();
            const depTask = allTasks.find(
              (item) => item.code.toUpperCase() === depUpper
            );
            const isCancelled = (task.cancelledDeps ?? []).some(
              (c) => c.toUpperCase() === depUpper
            );
            const isExternal = !depTask && !isCancelled;
            const resolved = depTask?.bucket === "done";
            return (
              <span
                key={dep}
                title={depTask ? `${depTask.code} ${depTask.title}` : dep}
                className={cn(
                  "inline-flex items-center gap-1 text-[11.5px]",
                  !isExternal && "font-mono",
                  isCancelled || resolved
                    ? "text-fg-muted line-through"
                    : isExternal
                      ? "text-warning"
                      : "text-danger"
                )}
              >
                {isCancelled ? (
                  <Tooltip>
                    <TooltipTrigger asChild>
                      <span className="inline-flex items-center text-warning">
                        <AlertTriangle className="h-2.5 w-2.5 shrink-0" />
                      </span>
                    </TooltipTrigger>
                    <TooltipContent>
                      {t("detail.depCancelledTooltip")}
                    </TooltipContent>
                  </Tooltip>
                ) : isExternal ? (
                  <Globe className="h-2.5 w-2.5 shrink-0" />
                ) : (
                  !resolved && <Lock className="h-2.5 w-2.5 shrink-0" />
                )}
                <span className="max-w-[200px] truncate">{dep}</span>
                <button
                  type="button"
                  onClick={() => handleToggleDep(dep)}
                  aria-label={t("detail.removeDepAria", { dep })}
                  className="text-fg-subtle hover:text-fg cursor-pointer"
                >
                  <X className="h-2.5 w-2.5" />
                </button>
              </span>
            );
          })}

          <Popover>
            <PopoverTrigger asChild>
              <button
                type="button"
                className="inline-flex h-6 items-center gap-1 rounded-md px-1.5 text-[11.5px] text-fg-muted hover:bg-surface-hover hover:text-fg cursor-pointer"
              >
                <Plus className="h-3 w-3" />
                <span>{t("detail.addDependency")}</span>
              </button>
            </PopoverTrigger>
            <PopoverContent align="start" className="w-72 p-2">
              <Input
                value={depSearch}
                onChange={(e) => setDepSearch(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault();
                    const trimmed = depSearch.trim();
                    if (!trimmed) return;
                    const exactTask = allTasks.find(
                      (item) =>
                        item.code.toLowerCase() === trimmed.toLowerCase()
                    );
                    const value = exactTask ? exactTask.code : trimmed;
                    if (!task.dependsOn.includes(value)) {
                      handleToggleDep(value);
                    }
                    setDepSearch("");
                  }
                }}
                placeholder={t("detail.depSearchPlaceholder")}
                className="mb-2 h-7 text-xs"
              />
              {depSearch.trim() &&
                !task.dependsOn.includes(depSearch.trim()) &&
                !allTasks.some(
                  (item) =>
                    item.code.toLowerCase() === depSearch.trim().toLowerCase()
                ) && (
                  <button
                    type="button"
                    onClick={() => {
                      handleToggleDep(depSearch.trim());
                      setDepSearch("");
                    }}
                    className="mb-1.5 flex w-full items-center gap-1.5 rounded-md bg-surface-secondary px-2 py-1.5 text-left text-xs text-fg transition-colors hover:bg-surface-hover cursor-pointer"
                  >
                    <Globe className="h-3 w-3 shrink-0 text-warning" />
                    <span className="truncate">
                      {t("detail.addExternalDep", { name: depSearch.trim() })}
                    </span>
                  </button>
                )}
              <div className="max-h-48 overflow-y-auto no-scrollbar space-y-0.5">
                {candidateDeps.slice(0, 30).map((item) => {
                  const selected = task.dependsOn.some(
                    (d) => d.toUpperCase() === item.code.toUpperCase()
                  );
                  return (
                    <button
                      key={item.code}
                      type="button"
                      onClick={() => handleToggleDep(item.code)}
                      className={cn(
                        "flex w-full items-center justify-between gap-2 rounded-md px-2 py-1.5 text-left text-xs transition-colors hover:bg-surface-hover cursor-pointer",
                        selected && "bg-surface-hover text-fg"
                      )}
                    >
                      <span className="flex items-center gap-1.5 min-w-0">
                        <span className="font-mono text-[11px] text-fg-muted shrink-0">
                          {item.code}
                        </span>
                        <span className="truncate text-fg">{item.title}</span>
                      </span>
                      {selected && (
                        <Check className="h-3.5 w-3.5 text-fg shrink-0" />
                      )}
                    </button>
                  );
                })}
              </div>
            </PopoverContent>
          </Popover>
        </div>
      </div>

      {/* External Refs */}
      <div className="flex items-start gap-3 py-2">
        <span className="w-16 shrink-0 pt-0.5 text-[12px] text-fg-muted">
          {t("detail.externalRefs")}
        </span>
        <div className="flex flex-1 flex-wrap items-center gap-2">
          {task.externalRefs.map((ref, idx) => {
            const safeUrl =
              ref.url && isSafeExternalUrl(ref.url) ? ref.url.trim() : null;
            return (
              <span
                key={`${ref.label}-${idx}`}
                className="inline-flex items-center gap-1 font-mono text-[11.5px] text-fg-secondary"
              >
                {safeUrl ? (
                  <a
                    href={safeUrl}
                    target="_blank"
                    rel="noreferrer noopener"
                    className="inline-flex items-center gap-1 underline-offset-2 hover:text-fg hover:underline"
                  >
                    <span>{ref.label}</span>
                    <ExternalLink className="h-2.5 w-2.5 text-fg-muted" />
                  </a>
                ) : (
                  <span>{ref.label}</span>
                )}
                <button
                  type="button"
                  onClick={() => handleRemoveRef(idx)}
                  aria-label={t("detail.removeRefAria", { label: ref.label })}
                  className="text-fg-subtle hover:text-fg cursor-pointer"
                >
                  <X className="h-2.5 w-2.5" />
                </button>
              </span>
            );
          })}

          <Popover open={refPopoverOpen} onOpenChange={setRefPopoverOpen}>
            <PopoverTrigger asChild>
              <button
                type="button"
                className="inline-flex h-6 items-center gap-1 rounded-md px-1.5 text-[11.5px] text-fg-muted hover:bg-surface-hover hover:text-fg cursor-pointer"
              >
                <Link2 className="h-3 w-3" />
                <span>{t("detail.addLink")}</span>
              </button>
            </PopoverTrigger>
            <PopoverContent align="start" className="w-64 p-2.5">
              <form onSubmit={handleAddRef} className="space-y-2">
                <Input
                  value={refLabel}
                  onChange={(e) => setRefLabel(e.target.value)}
                  placeholder={t("detail.refLabelPlaceholder")}
                  autoFocus
                  className="h-7.5 text-xs"
                />
                <Input
                  value={refUrl}
                  onChange={(e) => setRefUrl(e.target.value)}
                  placeholder={t("detail.refUrlPlaceholder")}
                  className="h-7.5 text-xs"
                />
                <div className="flex justify-end">
                  <Button
                    type="submit"
                    size="sm"
                    disabled={!refLabel.trim() && !refUrl.trim()}
                  >
                    {t("common.add")}
                  </Button>
                </div>
              </form>
            </PopoverContent>
          </Popover>
        </div>
      </div>
    </div>
  );
}
