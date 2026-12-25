import { useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  Archive,
  ArchiveRestore,
  Check,
  ExternalLink,
  Globe,
  Link2,
  Lock,
  Plus,
  Send,
  Trash2,
  X,
} from "lucide-react";
import { MarkdownPreview } from "@/components/MarkdownPreview";
import {
  BucketPill,
  PriorityPill,
  QuadrantPill,
  StatusGlyph,
  TaskTypeIcon,
  UrgencyPill,
} from "@/components/TaskIcons";
import { Button } from "@/components/ui/button";
import { useConfirm } from "@/components/ui/confirm-dialog";
import { Input } from "@/components/ui/input";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetTitle,
} from "@/components/ui/sheet";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Textarea } from "@/components/ui/textarea";
import { useToast } from "@/components/ui/toast";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { api, getErrorMessage, isUnauthorizedError } from "@/lib/api";
import {
  BUCKET_META,
  BUCKETS,
  formatRelativeTime,
  getTaskQuadrant,
  PRIORITIES,
  PRIORITY_META,
  TASK_TYPE_META,
  TASK_TYPES,
  URGENCIES,
  URGENCY_META,
} from "@/lib/constants";
import type {
  Bucket,
  ExternalRef,
  Priority,
  Project,
  Task,
  TaskNote,
  TaskType,
  UpdateTaskInput,
  Urgency,
} from "@/lib/types";
import { cn } from "@/lib/utils";

interface TaskDetailSheetProps {
  taskCode: string | null;
  initialTask?: Task | null;
  allTasks: Task[];
  projectsById: Record<string, Project>;
  onClose: () => void;
  onPatchTask: (code: string, patch: UpdateTaskInput) => Promise<Task | null>;
  onArchiveTask: (code: string, archived: boolean) => Promise<boolean>;
  onDeleteTask: (code: string) => Promise<boolean>;
}

interface SavedDraft {
  code: string;
  title: string;
  epic: string | null;
  nextAction: string;
  detailMd: string;
}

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

export function TaskDetailSheet({
  taskCode,
  initialTask,
  allTasks,
  projectsById,
  onClose,
  onPatchTask,
  onArchiveTask,
  onDeleteTask,
}: TaskDetailSheetProps) {
  const confirm = useConfirm();
  const toast = useToast();
  const savedDraftRef = useRef<SavedDraft | null>(null);
  const dirtyFieldsRef = useRef<Set<"title" | "epic" | "nextAction" | "detailMd">>(
    new Set()
  );
  const [detailTask, setDetailTask] = useState<Task | null>(
    initialTask ?? null
  );
  const [notes, setNotes] = useState<TaskNote[]>([]);
  const [loading, setLoading] = useState(false);
  const [detailLoaded, setDetailLoaded] = useState(
    Boolean(initialTask && initialTask.detailMd !== undefined)
  );

  // Editable draft fields
  const [title, setTitle] = useState("");
  const [epic, setEpic] = useState("");
  const [nextAction, setNextAction] = useState("");
  const [detailMd, setDetailMd] = useState("");
  const [descTab, setDescTab] = useState<"edit" | "preview">("preview");

  // Add tag / ref / note inputs
  const [tagInput, setTagInput] = useState("");
  const [refLabel, setRefLabel] = useState("");
  const [refUrl, setRefUrl] = useState("");
  const [refPopoverOpen, setRefPopoverOpen] = useState(false);
  const [depSearch, setDepSearch] = useState("");
  const [noteInput, setNoteInput] = useState("");
  const [submittingNote, setSubmittingNote] = useState(false);

  // Merge list updates while preserving detailTask.detailMd
  const liveTask = useMemo(() => {
    if (!taskCode) return null;
    const fromList = allTasks.find((t) => t.code === taskCode);
    if (detailTask?.code === taskCode) {
      return {
        ...detailTask,
        ...(fromList ?? {}),
        detailMd:
          detailTask.detailMd !== undefined
            ? detailTask.detailMd
            : fromList?.detailMd,
      };
    }
    return fromList ?? initialTask ?? null;
  }, [taskCode, detailTask, allTasks, initialTask]);

  useEffect(() => {
    if (!taskCode) {
      setDetailTask(null);
      setNotes([]);
      setDetailLoaded(false);
      savedDraftRef.current = null;
      dirtyFieldsRef.current.clear();
      return;
    }

    let cancelled = false;
    dirtyFieldsRef.current.clear();
    const hasInitialDetail = Boolean(
      initialTask &&
        initialTask.code === taskCode &&
        initialTask.detailMd !== undefined
    );
    setDetailLoaded(hasInitialDetail);
    setLoading(true);

    if (initialTask && initialTask.code === taskCode) {
      const seedMd = hasInitialDetail ? (initialTask.detailMd ?? "") : "";
      setTitle(initialTask.title);
      setEpic(initialTask.epic ?? "");
      setNextAction(initialTask.nextAction ?? "");
      setDetailMd(seedMd);
      setDescTab(hasInitialDetail && !seedMd.trim() ? "edit" : "preview");
      savedDraftRef.current = {
        code: initialTask.code,
        title: initialTask.title,
        epic: initialTask.epic ?? null,
        nextAction: (initialTask.nextAction ?? "").trim(),
        detailMd: seedMd,
      };
    } else {
      setTitle("");
      setEpic("");
      setNextAction("");
      setDetailMd("");
      setDescTab("preview");
      savedDraftRef.current = null;
    }

    api
      .getTaskDetail(taskCode)
      .then(({ task, notes: fetchedNotes }) => {
        if (cancelled) return;
        const md = task.detailMd ?? task.description ?? "";
        const dirty = dirtyFieldsRef.current;
        setDetailTask((prev) => {
          if (prev?.code === task.code && dirty.size > 0) {
            return {
              ...task,
              ...(dirty.has("title") ? { title: prev.title } : {}),
              ...(dirty.has("epic") ? { epic: prev.epic } : {}),
              ...(dirty.has("nextAction")
                ? { nextAction: prev.nextAction }
                : {}),
              ...(dirty.has("detailMd") ? { detailMd: prev.detailMd } : {}),
            };
          }
          return task;
        });
        setNotes(fetchedNotes);
        if (!dirty.has("title")) {
          setTitle(task.title);
        }
        if (!dirty.has("epic")) {
          setEpic(task.epic ?? "");
        }
        if (!dirty.has("nextAction")) {
          setNextAction(task.nextAction ?? "");
        }
        if (!dirty.has("detailMd")) {
          setDetailMd(md);
          setDescTab(md.trim() ? "preview" : "edit");
        }
        setDetailLoaded(true);
        const prevSaved =
          savedDraftRef.current?.code === task.code
            ? savedDraftRef.current
            : null;
        savedDraftRef.current = {
          code: task.code,
          title:
            prevSaved && dirty.has("title") ? prevSaved.title : task.title,
          epic:
            prevSaved && dirty.has("epic")
              ? prevSaved.epic
              : (task.epic ?? null),
          nextAction:
            prevSaved && dirty.has("nextAction")
              ? prevSaved.nextAction
              : (task.nextAction ?? "").trim(),
          detailMd:
            prevSaved && dirty.has("detailMd") ? prevSaved.detailMd : md,
        };
      })
      .catch((err) => {
        if (!cancelled && !isUnauthorizedError(err)) {
          toast.error(getErrorMessage(err, "加载需求详情失败"));
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [taskCode, toast]);

  const sortedNotes = useMemo(() => {
    return [...notes].sort(
      (a, b) =>
        new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()
    );
  }, [notes]);

  const candidateDeps = useMemo(() => {
    if (!liveTask) return [];
    const q = depSearch.trim().toLowerCase();
    return allTasks.filter((t) => {
      if (t.code === liveTask.code) return false;
      if (!q) return true;
      return (
        t.code.toLowerCase().includes(q) || t.title.toLowerCase().includes(q)
      );
    });
  }, [allTasks, liveTask, depSearch]);

  function getBaselineDraft(): SavedDraft | null {
    if (!liveTask) return null;
    if (savedDraftRef.current?.code === liveTask.code) {
      return savedDraftRef.current;
    }
    const baseline: SavedDraft = {
      code: liveTask.code,
      title: liveTask.title,
      epic: liveTask.epic ?? null,
      nextAction: (liveTask.nextAction ?? "").trim(),
      detailMd: liveTask.detailMd ?? liveTask.description ?? "",
    };
    savedDraftRef.current = baseline;
    return baseline;
  }

  async function patchField(patch: UpdateTaskInput) {
    if (!liveTask) return;
    const targetCode = liveTask.code;
    const prevDetail = detailTask;
    const prevSaved = savedDraftRef.current
      ? { ...savedDraftRef.current }
      : null;

    if (savedDraftRef.current?.code === targetCode) {
      if (patch.title !== undefined) {
        savedDraftRef.current.title = patch.title;
      }
      if (patch.epic !== undefined) {
        savedDraftRef.current.epic = patch.epic;
      }
      if (patch.nextAction !== undefined) {
        savedDraftRef.current.nextAction = patch.nextAction;
      }
      if (patch.detailMd !== undefined) {
        savedDraftRef.current.detailMd = patch.detailMd;
      }
    }

    setDetailTask((prev) => (prev ? { ...prev, ...patch } : prev));
    const updated = await onPatchTask(targetCode, patch);
    if (updated) {
      setDetailTask((prev) => (prev?.code === targetCode ? updated : prev));
      if (savedDraftRef.current?.code === targetCode) {
        if (patch.title !== undefined) {
          savedDraftRef.current.title = updated.title;
        }
        if (patch.epic !== undefined) {
          savedDraftRef.current.epic = updated.epic ?? null;
        }
        if (patch.nextAction !== undefined) {
          savedDraftRef.current.nextAction = (updated.nextAction ?? "").trim();
        }
        if (patch.detailMd !== undefined) {
          savedDraftRef.current.detailMd =
            updated.detailMd ?? updated.description ?? "";
        }
      }
    } else {
      setDetailTask((prev) => (prev?.code === targetCode ? prevDetail : prev));
      if (prevSaved && savedDraftRef.current?.code === targetCode) {
        savedDraftRef.current = prevSaved;
      }
    }
  }

  function handleSaveTitle() {
    const saved = getBaselineDraft();
    if (!liveTask || !saved) return;
    const trimmed = title.trim();
    if (!trimmed) {
      setTitle(saved.title);
      return;
    }
    if (trimmed !== saved.title) {
      void patchField({ title: trimmed });
    }
  }

  function handleSaveEpic() {
    const saved = getBaselineDraft();
    if (!liveTask || !saved) return;
    const next = epic.trim() || null;
    if (saved.epic !== next) {
      void patchField({ epic: next });
    }
  }

  function handleSaveNextAction() {
    const saved = getBaselineDraft();
    if (!liveTask || !saved) return;
    const next = nextAction.trim();
    if (saved.nextAction !== next) {
      void patchField({ nextAction: next });
    }
  }

  function handleSaveDetailMd() {
    if (!detailLoaded) return;
    const saved = getBaselineDraft();
    if (!liveTask || !saved) return;
    if (saved.detailMd !== detailMd) {
      void patchField({ detailMd });
    }
  }

  async function flushPendingDrafts(): Promise<void> {
    const saved = getBaselineDraft();
    if (!liveTask || !saved) return;
    const patch: UpdateTaskInput = {};
    const trimmedTitle = title.trim();
    if (trimmedTitle && trimmedTitle !== saved.title) {
      patch.title = trimmedTitle;
    }
    const nextEpic = epic.trim() || null;
    if (nextEpic !== saved.epic) {
      patch.epic = nextEpic;
    }
    const nextAct = nextAction.trim();
    if (nextAct !== saved.nextAction) {
      patch.nextAction = nextAct;
    }
    if (detailLoaded && detailMd !== saved.detailMd) {
      patch.detailMd = detailMd;
    }
    if (Object.keys(patch).length > 0) {
      await patchField(patch);
    }
  }

  async function handleRequestClose() {
    await flushPendingDrafts();
    onClose();
  }

  function handleAddTag(e: React.KeyboardEvent<HTMLInputElement>) {
    if (e.key !== "Enter" || !liveTask) return;
    e.preventDefault();
    const cleaned = tagInput.trim().replace(/^#/, "");
    if (!cleaned || liveTask.tags.includes(cleaned)) {
      setTagInput("");
      return;
    }
    setTagInput("");
    void patchField({ tags: [...liveTask.tags, cleaned] });
  }

  function handleRemoveTag(tag: string) {
    if (!liveTask) return;
    void patchField({ tags: liveTask.tags.filter((t) => t !== tag) });
  }

  function handleToggleDep(depCode: string) {
    if (!liveTask) return;
    const exists = liveTask.dependsOn.includes(depCode);
    const next = exists
      ? liveTask.dependsOn.filter((c) => c !== depCode)
      : [...liveTask.dependsOn, depCode];
    void patchField({ dependsOn: next });
  }

  function handleAddRef(e: React.FormEvent) {
    e.preventDefault();
    if (!liveTask) return;
    const trimmedUrl = refUrl.trim();
    const label = refLabel.trim() || trimmedUrl;
    if (!label) return;
    if (trimmedUrl && !isSafeExternalUrl(trimmedUrl)) {
      toast.error("链接仅支持 http://、https:// 或 mailto: 协议");
      return;
    }
    const newRef: ExternalRef = {
      label,
      url: trimmedUrl || undefined,
    };
    setRefLabel("");
    setRefUrl("");
    setRefPopoverOpen(false);
    void patchField({ externalRefs: [...liveTask.externalRefs, newRef] });
  }

  function handleRemoveRef(index: number) {
    if (!liveTask) return;
    const next = liveTask.externalRefs.filter((_, idx) => idx !== index);
    void patchField({ externalRefs: next });
  }

  async function handleAddNote(e: React.FormEvent) {
    e.preventDefault();
    if (!liveTask) return;
    const content = noteInput.trim();
    if (!content || submittingNote) return;
    setSubmittingNote(true);
    try {
      const created = await api.addTaskNote(liveTask.code, content);
      setNotes((prev) => [created, ...prev]);
      setNoteInput("");
    } catch (err) {
      if (!isUnauthorizedError(err)) {
        toast.error(getErrorMessage(err, "添加进展失败"));
      }
    } finally {
      setSubmittingNote(false);
    }
  }

  async function handleDeleteNote(noteId: string) {
    if (!liveTask) return;
    const ok = await confirm({
      title: "删除进展记录",
      confirmText: "删除",
    });
    if (!ok) return;
    const prevNotes = notes;
    setNotes((prev) => prev.filter((n) => n.id !== noteId));
    try {
      await api.deleteTaskNote(liveTask.code, noteId);
    } catch (err) {
      setNotes(prevNotes);
      if (!isUnauthorizedError(err)) {
        toast.error(getErrorMessage(err, "删除进展失败"));
      }
    }
  }

  async function handleArchive() {
    if (!liveTask) return;
    await flushPendingDrafts();
    const ok = await onArchiveTask(liveTask.code, true);
    if (ok) onClose();
  }

  async function handleRestore() {
    if (!liveTask) return;
    const ok = await onArchiveTask(liveTask.code, false);
    if (ok) {
      setDetailTask((prev) => (prev ? { ...prev, archivedAt: null } : prev));
    }
  }

  async function handleDelete() {
    if (!liveTask) return;
    const ok = await confirm({
      title: `删除需求 ${liveTask.code}`,
      detail: "删除后无法恢复",
      confirmText: "删除",
    });
    if (!ok) return;
    const deleted = await onDeleteTask(liveTask.code);
    if (deleted) onClose();
  }

  const project = liveTask ? projectsById[liveTask.projectId] : undefined;
  const quadrant = liveTask ? getTaskQuadrant(liveTask) : "Q4";

  return (
    <Sheet
      open={Boolean(taskCode)}
      onOpenChange={(open) => {
        if (!open) void handleRequestClose();
      }}
    >
      <SheetContent
        hideClose
        className="w-full sm:max-w-[560px] border-l border-line-strong bg-surface-elevated p-0 shadow-[var(--wlp-shadow-sheet)]"
      >
        <SheetTitle className="sr-only">
          {liveTask ? `${liveTask.code} ${liveTask.title}` : "Task"}
        </SheetTitle>
        <SheetDescription className="sr-only">
          {liveTask?.code ?? ""}
        </SheetDescription>

        {liveTask && (
          <div className="flex h-full flex-col">
            {/* Top header */}
            <div className="flex items-center justify-between gap-2 border-b border-line px-5 py-3">
              <div className="flex items-center gap-2.5 min-w-0">
                {project && (
                  <span className="inline-flex items-center gap-1.5 text-[12px] text-fg-muted">
                    <span
                      className="h-1.5 w-1.5 rounded-full opacity-75"
                      style={{ backgroundColor: project.color || "#52525B" }}
                    />
                    <span className="max-w-[110px] truncate">
                      {project.name}
                    </span>
                  </span>
                )}
                <span className="font-mono text-[12px] text-fg-muted">
                  {liveTask.code}
                </span>
                <QuadrantPill quadrant={quadrant} />
                {liveTask.isBlocked && (
                  <Lock className="h-3 w-3 text-danger" />
                )}
                {liveTask.archivedAt && (
                  <span className="text-[11.5px] font-medium text-fg-muted">
                    已归档
                  </span>
                )}
              </div>

              <div className="flex items-center gap-1 shrink-0">
                {liveTask.archivedAt ? (
                  <>
                    <Tooltip>
                      <TooltipTrigger asChild>
                        <Button
                          size="icon-sm"
                          variant="ghost"
                          onClick={() => void handleRestore()}
                          aria-label="恢复"
                          className="text-fg-muted hover:text-fg"
                        >
                          <ArchiveRestore className="h-3.5 w-3.5" />
                        </Button>
                      </TooltipTrigger>
                      <TooltipContent>恢复</TooltipContent>
                    </Tooltip>

                    <Tooltip>
                      <TooltipTrigger asChild>
                        <Button
                          size="icon-sm"
                          variant="ghost"
                          onClick={() => void handleDelete()}
                          aria-label="永久删除"
                          className="text-fg-muted hover:text-danger"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </Button>
                      </TooltipTrigger>
                      <TooltipContent>永久删除</TooltipContent>
                    </Tooltip>
                  </>
                ) : (
                  <Tooltip>
                    <TooltipTrigger asChild>
                      <Button
                        size="icon-sm"
                        variant="ghost"
                        onClick={() => void handleArchive()}
                        aria-label="归档"
                        className="text-fg-muted hover:text-fg"
                      >
                        <Archive className="h-3.5 w-3.5" />
                      </Button>
                    </TooltipTrigger>
                    <TooltipContent>归档</TooltipContent>
                  </Tooltip>
                )}

                <Button
                  size="icon-sm"
                  variant="ghost"
                  onClick={() => void handleRequestClose()}
                  aria-label="关闭"
                  className="text-fg-muted hover:text-fg"
                >
                  <X className="h-4 w-4" />
                </Button>
              </div>
            </div>

            {/* Flat inline property strip */}
            <div className="flex flex-wrap items-center gap-2 border-b border-line px-5 py-2">
              <Select
                value={liveTask.bucket}
                onValueChange={(v) => void patchField({ bucket: v as Bucket })}
              >
                <SelectTrigger className="h-7 w-auto border-transparent bg-transparent px-1.5 hover:bg-surface-hover">
                  <SelectValue>
                    <BucketPill bucket={liveTask.bucket} />
                  </SelectValue>
                </SelectTrigger>
                <SelectContent>
                  {BUCKETS.map((b) => (
                    <SelectItem key={b} value={b}>
                      <span className="inline-flex items-center gap-2">
                        <StatusGlyph bucket={b} size={9} />
                        {BUCKET_META[b].label}
                      </span>
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>

              <span className="h-3 w-px bg-line-strong" />

              <Select
                value={liveTask.priority}
                onValueChange={(v) =>
                  void patchField({ priority: v as Priority })
                }
              >
                <SelectTrigger className="h-7 w-auto border-transparent bg-transparent px-1.5 hover:bg-surface-hover">
                  <SelectValue>
                    <PriorityPill priority={liveTask.priority} />
                  </SelectValue>
                </SelectTrigger>
                <SelectContent>
                  {PRIORITIES.map((p) => (
                    <SelectItem key={p} value={p}>
                      <span className="inline-flex items-center gap-2">
                        <span
                          className={cn(
                            "h-1.5 w-1.5 rounded-full",
                            PRIORITY_META[p].dot
                          )}
                        />
                        {p}
                      </span>
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>

              <span className="h-3 w-px bg-line-strong" />

              <Select
                value={liveTask.urgency}
                onValueChange={(v) =>
                  void patchField({ urgency: v as Urgency })
                }
              >
                <SelectTrigger className="h-7 w-auto border-transparent bg-transparent px-1.5 hover:bg-surface-hover">
                  <SelectValue>
                    <UrgencyPill urgency={liveTask.urgency} />
                  </SelectValue>
                </SelectTrigger>
                <SelectContent>
                  {URGENCIES.map((u) => (
                    <SelectItem key={u} value={u}>
                      <span className="inline-flex items-center gap-2">
                        <span
                          className={cn(
                            "h-1.5 w-1.5 rounded-full",
                            URGENCY_META[u].dot
                          )}
                        />
                        {URGENCY_META[u].label}
                      </span>
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>

              <span className="h-3 w-px bg-line-strong" />

              <Select
                value={liveTask.type}
                onValueChange={(v) => void patchField({ type: v as TaskType })}
              >
                <SelectTrigger className="h-7 w-auto border-transparent bg-transparent px-1.5 hover:bg-surface-hover">
                  <SelectValue>
                    <span className="inline-flex items-center gap-1.5 text-[12px] text-fg-secondary">
                      <TaskTypeIcon type={liveTask.type} className="h-3 w-3" />
                      {TASK_TYPE_META[liveTask.type].label}
                    </span>
                  </SelectValue>
                </SelectTrigger>
                <SelectContent>
                  {TASK_TYPES.map((t) => (
                    <SelectItem key={t} value={t}>
                      <span className="inline-flex items-center gap-2">
                        <TaskTypeIcon type={t} className="h-3.5 w-3.5" />
                        {TASK_TYPE_META[t].label}
                      </span>
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>

            {/* Scrollable body */}
            <div className="flex-1 overflow-y-auto px-5 py-4 space-y-5">
              {/* Editable Title */}
              <input
                type="text"
                value={title}
                onChange={(e) => {
                  dirtyFieldsRef.current.add("title");
                  setTitle(e.target.value);
                }}
                onBlur={handleSaveTitle}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.currentTarget.blur();
                  }
                }}
                className="w-full bg-transparent text-[17px] font-semibold tracking-tight text-fg placeholder:text-fg-subtle focus:outline-none"
                placeholder="标题"
              />

              {/* Flat Metadata Rows */}
              <div className="divide-y divide-line border-y border-line">
                {/* Epic */}
                <div className="flex items-center gap-3 py-2">
                  <span className="w-12 shrink-0 text-[12px] text-fg-muted">
                    系列
                  </span>
                  <input
                    type="text"
                    value={epic}
                    onChange={(e) => {
                      dirtyFieldsRef.current.add("epic");
                      setEpic(e.target.value);
                    }}
                    onBlur={handleSaveEpic}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") e.currentTarget.blur();
                    }}
                    placeholder="—"
                    className="h-6.5 flex-1 rounded-md bg-transparent px-1.5 text-[12.5px] text-fg placeholder:text-fg-subtle hover:bg-surface-hover/60 focus:bg-surface-hover/60 focus:outline-none"
                  />
                </div>

                {/* Tags */}
                <div className="flex items-start gap-3 py-2">
                  <span className="w-12 shrink-0 pt-0.5 text-[12px] text-fg-muted">
                    标签
                  </span>
                  <div className="flex flex-1 flex-wrap items-center gap-x-2.5 gap-y-1">
                    {liveTask.tags.map((tag) => (
                      <span
                        key={tag}
                        className="inline-flex items-center gap-1 text-[12px] text-fg-secondary"
                      >
                        <span>#{tag}</span>
                        <button
                          type="button"
                          onClick={() => handleRemoveTag(tag)}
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
                      placeholder="+ 标签"
                      className="h-6 w-20 rounded-md bg-transparent px-1 text-[12px] text-fg placeholder:text-fg-subtle focus:bg-surface-hover/60 focus:outline-none"
                    />
                  </div>
                </div>

                {/* Dependencies (Internal Tasks + External Blockers) */}
                <div className="flex items-start gap-3 py-2">
                  <span className="w-12 shrink-0 pt-0.5 text-[12px] text-fg-muted">
                    依赖
                  </span>
                  <div className="flex flex-1 flex-wrap items-center gap-2">
                    {liveTask.dependsOn.map((dep) => {
                      const depUpper = dep.toUpperCase();
                      const depTask = allTasks.find(
                        (t) => t.code.toUpperCase() === depUpper
                      );
                      const isCancelled = (liveTask.cancelledDeps ?? []).some(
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
                              <TooltipContent>前置已取消</TooltipContent>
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
                          <span>依赖</span>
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
                                (t) =>
                                  t.code.toLowerCase() === trimmed.toLowerCase()
                              );
                              const value = exactTask ? exactTask.code : trimmed;
                              if (!liveTask.dependsOn.includes(value)) {
                                handleToggleDep(value);
                              }
                              setDepSearch("");
                            }
                          }}
                          placeholder="搜需求编号/标题，或输入外部依赖回车"
                          className="mb-2 h-7 text-xs"
                        />
                        {depSearch.trim() &&
                          !liveTask.dependsOn.includes(depSearch.trim()) &&
                          !allTasks.some(
                            (t) =>
                              t.code.toLowerCase() ===
                              depSearch.trim().toLowerCase()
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
                                添加外部依赖「{depSearch.trim()}」
                              </span>
                            </button>
                          )}
                        <div className="max-h-48 overflow-y-auto no-scrollbar space-y-0.5">
                          {candidateDeps.slice(0, 30).map((t) => {
                            const selected = liveTask.dependsOn.some(
                              (d) => d.toUpperCase() === t.code.toUpperCase()
                            );
                            return (
                              <button
                                key={t.code}
                                type="button"
                                onClick={() => handleToggleDep(t.code)}
                                className={cn(
                                  "flex w-full items-center justify-between gap-2 rounded-md px-2 py-1.5 text-left text-xs transition-colors hover:bg-surface-hover cursor-pointer",
                                  selected && "bg-surface-hover text-fg"
                                )}
                              >
                                <span className="flex items-center gap-1.5 min-w-0">
                                  <span className="font-mono text-[11px] text-fg-muted shrink-0">
                                    {t.code}
                                  </span>
                                  <span className="truncate text-fg">
                                    {t.title}
                                  </span>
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
                  <span className="w-12 shrink-0 pt-0.5 text-[12px] text-fg-muted">
                    外链
                  </span>
                  <div className="flex flex-1 flex-wrap items-center gap-2">
                    {liveTask.externalRefs.map((ref, idx) => {
                      const safeUrl =
                        ref.url && isSafeExternalUrl(ref.url)
                          ? ref.url.trim()
                          : null;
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
                            className="text-fg-subtle hover:text-fg cursor-pointer"
                          >
                            <X className="h-2.5 w-2.5" />
                          </button>
                        </span>
                      );
                    })}

                    <Popover
                      open={refPopoverOpen}
                      onOpenChange={setRefPopoverOpen}
                    >
                      <PopoverTrigger asChild>
                        <button
                          type="button"
                          className="inline-flex h-6 items-center gap-1 rounded-md px-1.5 text-[11.5px] text-fg-muted hover:bg-surface-hover hover:text-fg cursor-pointer"
                        >
                          <Link2 className="h-3 w-3" />
                          <span>链接</span>
                        </button>
                      </PopoverTrigger>
                      <PopoverContent align="start" className="w-64 p-2.5">
                        <form onSubmit={handleAddRef} className="space-y-2">
                          <Input
                            value={refLabel}
                            onChange={(e) => setRefLabel(e.target.value)}
                            placeholder="标识（如 PR #42 / 设计稿）"
                            autoFocus
                            className="h-7.5 text-xs"
                          />
                          <Input
                            value={refUrl}
                            onChange={(e) => setRefUrl(e.target.value)}
                            placeholder="https://..."
                            className="h-7.5 text-xs"
                          />
                          <div className="flex justify-end">
                            <Button
                              type="submit"
                              size="sm"
                              disabled={!refLabel.trim() && !refUrl.trim()}
                            >
                              添加
                            </Button>
                          </div>
                        </form>
                      </PopoverContent>
                    </Popover>
                  </div>
                </div>
              </div>

              {/* Next Action (multi-line compact Textarea) */}
              <div className="space-y-1.5">
                <label className="text-[11.5px] font-medium text-fg-muted">
                  下一步
                </label>
                <Textarea
                  rows={2}
                  value={nextAction}
                  onChange={(e) => {
                    dirtyFieldsRef.current.add("nextAction");
                    setNextAction(e.target.value);
                  }}
                  onBlur={handleSaveNextAction}
                  placeholder="下一步动作"
                  className="min-h-[56px] resize-none text-[13px] leading-relaxed"
                />
              </div>

              {/* Detail Markdown (detailMd) */}
              <div className="space-y-1.5">
                <Tabs
                  value={detailLoaded ? descTab : "preview"}
                  onValueChange={(v) => {
                    if (detailLoaded) setDescTab(v as "edit" | "preview");
                  }}
                >
                  <div className="flex items-center justify-between">
                    <span className="text-[11.5px] font-medium text-fg-muted">
                      详情
                    </span>
                    <TabsList>
                      <TabsTrigger value="edit" disabled={!detailLoaded}>
                        编辑
                      </TabsTrigger>
                      <TabsTrigger value="preview">预览</TabsTrigger>
                    </TabsList>
                  </div>

                  <TabsContent value="edit" className="mt-1.5">
                    <Textarea
                      value={detailMd}
                      disabled={!detailLoaded}
                      onChange={(e) => {
                        dirtyFieldsRef.current.add("detailMd");
                        setDetailMd(e.target.value);
                      }}
                      onBlur={handleSaveDetailMd}
                      placeholder="Markdown"
                      className="min-h-[150px] font-mono text-[12.5px] leading-relaxed"
                    />
                  </TabsContent>

                  <TabsContent value="preview" className="mt-1.5">
                    <div
                      onDoubleClick={() => {
                        if (detailLoaded) setDescTab("edit");
                      }}
                      className="min-h-[96px] rounded-md border border-line bg-surface-secondary/60 p-3"
                    >
                      {!detailLoaded ? (
                        loading ? (
                          <div className="space-y-2 py-1" aria-label="加载详情中">
                            <div className="h-3.5 w-3/4 rounded bg-surface-hover animate-pulse" />
                            <div className="h-3.5 w-1/2 rounded bg-surface-hover animate-pulse" />
                          </div>
                        ) : (
                          <p className="text-[12.5px] text-fg-subtle">
                            详情暂未加载
                          </p>
                        )
                      ) : (
                        <MarkdownPreview content={detailMd} />
                      )}
                    </div>
                  </TabsContent>
                </Tabs>
              </div>

              {/* Progress Notes Stream */}
              <div className="space-y-2 border-t border-line pt-4">
                <div className="flex items-center justify-between">
                  <span className="text-[11.5px] font-medium text-fg-muted">
                    进展动态
                  </span>
                  <span className="font-mono text-[11px] text-fg-subtle tabular-nums">
                    {sortedNotes.length}
                  </span>
                </div>

                {loading && sortedNotes.length === 0 ? (
                  <div className="h-8 rounded-md bg-surface-secondary animate-pulse" />
                ) : (
                  <div className="divide-y divide-line">
                    {sortedNotes.map((note) => (
                      <div
                        key={note.id}
                        className="group flex items-start justify-between gap-2 py-2 text-[12.5px]"
                      >
                        <p className="min-w-0 flex-1 whitespace-pre-wrap break-words leading-relaxed text-fg">
                          {note.content}
                        </p>
                        <div className="flex items-center gap-1 shrink-0 pt-0.5">
                          <span className="font-mono text-[10.5px] text-fg-muted">
                            {formatRelativeTime(note.createdAt)}
                          </span>
                          <button
                            type="button"
                            onClick={() => void handleDeleteNote(note.id)}
                            className="inline-flex h-5 w-5 items-center justify-center rounded text-fg-subtle opacity-0 transition-opacity hover:text-danger group-hover:opacity-100 cursor-pointer"
                          >
                            <X className="h-3 w-3" />
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>

            {/* Bottom Note Composer */}
            <form
              onSubmit={handleAddNote}
              className="flex items-center gap-2 border-t border-line bg-surface-elevated px-5 py-3"
            >
              <Input
                value={noteInput}
                onChange={(e) => setNoteInput(e.target.value)}
                placeholder="记录进展"
                className="h-8 bg-surface-secondary border-line focus:bg-surface"
              />
              <Button
                type="submit"
                size="icon"
                disabled={!noteInput.trim() || submittingNote}
                className="h-8 w-8 shrink-0"
              >
                <Send className="h-3.5 w-3.5" />
              </Button>
            </form>
          </div>
        )}
      </SheetContent>
    </Sheet>
  );
}
