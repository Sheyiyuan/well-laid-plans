import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  Archive,
  ArchiveRestore,
  Copy,
  ImagePlus,
  LoaderCircle,
  Lock,
  RefreshCw,
  Trash2,
  X,
} from "lucide-react";
import { ImageLightbox } from "@/components/ImageLightbox";
import { attachmentMarkdown, MarkdownPreview } from "@/components/MarkdownPreview";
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
import {
  api,
  getErrorMessage,
  isConflictError,
  isUnauthorizedError,
} from "@/lib/api";
import {
  BUCKETS,
  getTaskQuadrant,
  PRIORITIES,
  PRIORITY_META,
  TASK_TYPES,
  URGENCIES,
  URGENCY_META,
} from "@/lib/constants";
import {
  formatFileSize,
  getBucketLabel,
  getTaskTypeLabel,
  getUrgencyLabel,
  t as translateCurrent,
  useI18n,
} from "@/lib/i18n";
import {
  clipboardImage,
  compressImageForUpload,
  IMAGE_TYPES,
} from "@/lib/imageCompress";
import type {
  Bucket,
  Priority,
  Project,
  StorageStatus,
  Task,
  TaskAttachment,
  TaskNote,
  TaskType,
  UpdateTaskInput,
  Urgency,
} from "@/lib/types";
import { cn } from "@/lib/utils";
import { TaskMetaSection } from "./TaskMetaSection";
import { TaskNoteComposer, TaskNotesList } from "./TaskNotesSection";

export type PatchFieldResult = "ok" | "conflict" | "error";

function sameTaskCode(
  a: string | null | undefined,
  b: string | null | undefined
): boolean {
  if (!a || !b) return false;
  return a.trim().toUpperCase() === b.trim().toUpperCase();
}

interface TaskDetailSheetProps {
  taskCode: string | null;
  initialTask?: Task | null;
  allTasks: Task[];
  projects: Project[];
  projectsById: Record<string, Project>;
  onClose: () => void;
  onPatchTask: (
    code: string,
    patch: UpdateTaskInput,
    opts?: { rethrowConflict?: boolean }
  ) => Promise<Task | null>;
  onTaskUpdatedAtChange?: (code: string, updatedAt: string) => void;
  onArchiveTask: (code: string, archived: boolean) => Promise<Task | null>;
  onDeleteTask: (code: string) => Promise<boolean>;
  onRefreshWorkspace?: () => void;
}

interface SavedDraft {
  code: string;
  title: string;
  epic: string | null;
  nextAction: string;
  detailMd: string;
}

export function TaskDetailSheet({
  taskCode,
  initialTask,
  allTasks,
  projects,
  projectsById,
  onClose,
  onPatchTask,
  onTaskUpdatedAtChange,
  onArchiveTask,
  onDeleteTask,
  onRefreshWorkspace,
}: TaskDetailSheetProps) {
  const confirm = useConfirm();
  const toast = useToast();
  const { locale, t } = useI18n();
  const sheetContentRef = useRef<HTMLDivElement | null>(null);
  const detailEditorRef = useRef<HTMLTextAreaElement>(null);
  const imagePickerRef = useRef<HTMLInputElement>(null);
  const detailUploadRef = useRef<Promise<PatchFieldResult> | null>(null);
  const savedDraftRef = useRef<SavedDraft | null>(null);
  const dirtyFieldsRef = useRef<
    Set<"title" | "epic" | "nextAction" | "detailMd">
  >(new Set());
  const activeTaskCodeRef = useRef<string | null>(taskCode);
  activeTaskCodeRef.current = taskCode;
  const latestUpdatedAtRef = useRef<string | undefined>(initialTask?.updatedAt);
  const conflictRef = useRef(false);
  const patchQueueRef = useRef<Promise<void>>(Promise.resolve());
  const pendingPatchesRef = useRef(0);
  const noteBusyRef = useRef(false);
  const bgReloadTargetRef = useRef<string | null>(null);
  const handleNoteBusyChange = useCallback((busy: boolean) => {
    noteBusyRef.current = busy;
  }, []);

  const [detailTask, setDetailTask] = useState<Task | null>(
    initialTask ?? null
  );
  const [notes, setNotes] = useState<TaskNote[]>([]);
  const [attachments, setAttachments] = useState<TaskAttachment[]>([]);
  const [storage, setStorage] = useState<StorageStatus | null>(null);
  const [uploading, setUploading] = useState(false);
  const [loading, setLoading] = useState(false);
  const [loadFailed, setLoadFailed] = useState(false);
  const [detailLoaded, setDetailLoaded] = useState(
    Boolean(initialTask && initialTask.detailMd !== undefined)
  );

  // Optimistic lock conflict banner state
  const [hasConflict, setHasConflict] = useState(false);
  const [conflictTask, setConflictTask] = useState<Task | null>(null);
  const [reloadingLatest, setReloadingLatest] = useState(false);

  // Editable draft fields
  const [title, setTitle] = useState("");
  const [epic, setEpic] = useState("");
  const [nextAction, setNextAction] = useState("");
  const [detailMd, setDetailMd] = useState("");
  const [descTab, setDescTab] = useState<"edit" | "preview">("preview");

  const draftValuesRef = useRef({ title, epic, nextAction, detailMd });
  draftValuesRef.current = { title, epic, nextAction, detailMd };

  const listTask = useMemo(
    () =>
      taskCode
        ? allTasks.find((item) => sameTaskCode(item.code, taskCode))
        : undefined,
    [taskCode, allTasks]
  );

  // Merge list updates while preserving detailTask.detailMd and latest updatedAt
  const liveTask = useMemo(() => {
    if (!taskCode) return null;
    const fromList = listTask;
    if (detailTask && sameTaskCode(detailTask.code, taskCode)) {
      const mergedUpdatedAt =
        detailTask.updatedAt && fromList?.updatedAt
          ? detailTask.updatedAt >= fromList.updatedAt
            ? detailTask.updatedAt
            : fromList.updatedAt
          : detailTask.updatedAt ?? fromList?.updatedAt;
      return {
        ...detailTask,
        ...(fromList ?? {}),
        detailMd:
          detailTask.detailMd !== undefined
            ? detailTask.detailMd
            : fromList?.detailMd,
        updatedAt: mergedUpdatedAt,
      };
    }
    const matchedInitial =
      initialTask && sameTaskCode(initialTask.code, taskCode)
        ? initialTask
        : null;
    return fromList ?? matchedInitial ?? null;
  }, [taskCode, detailTask, listTask, initialTask]);

  if (
    liveTask &&
    sameTaskCode(liveTask.code, taskCode) &&
    liveTask.updatedAt &&
    !latestUpdatedAtRef.current
  ) {
    latestUpdatedAtRef.current = liveTask.updatedAt;
  }

  const applyFreshDetail = useCallback((task: Task, fetchedNotes?: TaskNote[]) => {
    const md = task.detailMd ?? task.description ?? "";
    dirtyFieldsRef.current.clear();
    latestUpdatedAtRef.current = task.updatedAt;
    bgReloadTargetRef.current = null;
    conflictRef.current = false;
    patchQueueRef.current = Promise.resolve();
    pendingPatchesRef.current = 0;
    setDetailTask(task);
    if (fetchedNotes !== undefined) {
      setNotes(fetchedNotes);
    }
    setTitle(task.title);
    setEpic(task.epic ?? "");
    setNextAction(task.nextAction ?? "");
    setDetailMd(md);
    setDescTab(md.trim() ? "preview" : "edit");
    setDetailLoaded(true);
    setLoadFailed(false);
    setHasConflict(false);
    setConflictTask(null);
    savedDraftRef.current = {
      code: task.code,
      title: task.title,
      epic: task.epic ?? null,
      nextAction: (task.nextAction ?? "").trim(),
      detailMd: md,
    };
  }, []);

  useEffect(() => {
    setAttachments([]);
    setStorage(null);
    setUploading(false);
    detailUploadRef.current = null;
    setNotes([]);
    if (!taskCode) {
      latestUpdatedAtRef.current = undefined;
      bgReloadTargetRef.current = null;
      noteBusyRef.current = false;
      conflictRef.current = false;
      patchQueueRef.current = Promise.resolve();
      pendingPatchesRef.current = 0;
      setDetailTask(null);
      setDetailLoaded(false);
      setLoadFailed(false);
      setHasConflict(false);
      setConflictTask(null);
      savedDraftRef.current = null;
      dirtyFieldsRef.current.clear();
      return;
    }

    let cancelled = false;
    dirtyFieldsRef.current.clear();
    bgReloadTargetRef.current = null;
    noteBusyRef.current = false;
    conflictRef.current = false;
    patchQueueRef.current = Promise.resolve();
    pendingPatchesRef.current = 0;
    setLoadFailed(false);
    setHasConflict(false);
    setConflictTask(null);

    const matchedInitial =
      initialTask && sameTaskCode(initialTask.code, taskCode)
        ? initialTask
        : null;
    latestUpdatedAtRef.current = matchedInitial?.updatedAt;

    const hasInitialDetail = Boolean(
      matchedInitial && matchedInitial.detailMd !== undefined
    );
    setDetailLoaded(hasInitialDetail);
    setLoading(true);

    if (matchedInitial) {
      const seedMd = hasInitialDetail ? (matchedInitial.detailMd ?? "") : "";
      setDetailTask(matchedInitial);
      setTitle(matchedInitial.title);
      setEpic(matchedInitial.epic ?? "");
      setNextAction(matchedInitial.nextAction ?? "");
      setDetailMd(seedMd);
      setDescTab(hasInitialDetail && !seedMd.trim() ? "edit" : "preview");
      savedDraftRef.current = {
        code: matchedInitial.code,
        title: matchedInitial.title,
        epic: matchedInitial.epic ?? null,
        nextAction: (matchedInitial.nextAction ?? "").trim(),
        detailMd: seedMd,
      };
    } else {
      setDetailTask(null);
      setTitle("");
      setEpic("");
      setNextAction("");
      setDetailMd("");
      setDescTab("preview");
      savedDraftRef.current = null;
    }

    api
      .getStorageStatus()
      .then((status) => {
        if (!cancelled) setStorage(status);
      })
      .catch(() => {
        // Keep the editor usable when storage is unavailable.
      });

    api
      .getTaskDetail(taskCode)
      .then(({ task, notes: fetchedNotes, attachments }) => {
        if (cancelled) return;
        const md = task.detailMd ?? task.description ?? "";
        const dirty = dirtyFieldsRef.current;
        if (
          task.updatedAt &&
          (!latestUpdatedAtRef.current ||
            task.updatedAt > latestUpdatedAtRef.current)
        ) {
          latestUpdatedAtRef.current = task.updatedAt;
        }
        setDetailTask((prev) => {
          const nextUpdatedAt =
            prev?.updatedAt &&
            (!task.updatedAt || prev.updatedAt > task.updatedAt)
              ? prev.updatedAt
              : task.updatedAt;
          if (prev && sameTaskCode(prev.code, task.code) && dirty.size > 0) {
            return {
              ...task,
              updatedAt: nextUpdatedAt,
              ...(dirty.has("title") ? { title: prev.title } : {}),
              ...(dirty.has("epic") ? { epic: prev.epic } : {}),
              ...(dirty.has("nextAction")
                ? { nextAction: prev.nextAction }
                : {}),
              ...(dirty.has("detailMd") ? { detailMd: prev.detailMd } : {}),
            };
          }
          if (
            prev &&
            sameTaskCode(prev.code, task.code) &&
            prev.updatedAt &&
            (!task.updatedAt || prev.updatedAt > task.updatedAt)
          ) {
            return { ...task, updatedAt: prev.updatedAt };
          }
          return task;
        });
        setNotes(fetchedNotes);
        setAttachments(attachments);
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
        setLoadFailed(false);
        const prevSaved =
          savedDraftRef.current &&
          sameTaskCode(savedDraftRef.current.code, task.code)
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
        if (!cancelled) {
          setLoadFailed(true);
          if (!isUnauthorizedError(err)) {
            toast.error(
              getErrorMessage(err, translateCurrent("detail.loadError"))
            );
          }
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [taskCode, toast]);

  // Silent background reload when workspace sync discovers a newer updatedAt for the open task.
  // Never overwrites unsaved edits or an active note draft; lets optimistic concurrency handle conflicts.
  const listUpdatedAt = listTask?.updatedAt;
  useEffect(() => {
    if (!taskCode || !detailLoaded || loading || reloadingLatest) return;
    if (!listUpdatedAt || !latestUpdatedAtRef.current) return;
    if (listUpdatedAt <= latestUpdatedAtRef.current) return;
    if (bgReloadTargetRef.current === listUpdatedAt) return;
    if (
      dirtyFieldsRef.current.size > 0 ||
      pendingPatchesRef.current > 0 ||
      detailUploadRef.current ||
      conflictRef.current ||
      noteBusyRef.current
    ) {
      return;
    }

    let cancelled = false;
    bgReloadTargetRef.current = listUpdatedAt;

    api
      .getTaskDetail(taskCode)
      .then(({ task, notes: fetchedNotes, attachments }) => {
        if (cancelled || !sameTaskCode(activeTaskCodeRef.current, taskCode)) {
          return;
        }
        // Re-check guards in case the user started editing while the request was in flight
        if (
          dirtyFieldsRef.current.size > 0 ||
          pendingPatchesRef.current > 0 ||
          detailUploadRef.current ||
          (task.updatedAt &&
            latestUpdatedAtRef.current &&
            task.updatedAt < latestUpdatedAtRef.current) ||
          conflictRef.current ||
          noteBusyRef.current
        ) {
          return;
        }
        const md = task.detailMd ?? task.description ?? "";
        latestUpdatedAtRef.current = task.updatedAt;
        setDetailTask(task);
        setNotes(fetchedNotes);
        setAttachments(attachments);
        setTitle(task.title);
        setEpic(task.epic ?? "");
        setNextAction(task.nextAction ?? "");
        setDetailMd(md);
        savedDraftRef.current = {
          code: task.code,
          title: task.title,
          epic: task.epic ?? null,
          nextAction: (task.nextAction ?? "").trim(),
          detailMd: md,
        };
      })
      .catch(() => {
        // Silent background refresh failure; keep current view intact
      })
      .finally(() => {
        if (bgReloadTargetRef.current === listUpdatedAt) {
          bgReloadTargetRef.current = null;
        }
      });

    return () => {
      cancelled = true;
    };
  }, [taskCode, listUpdatedAt, detailLoaded, loading, reloadingLatest]);

  function getBaselineDraft(): SavedDraft | null {
    if (!liveTask) return null;
    if (
      savedDraftRef.current &&
      sameTaskCode(savedDraftRef.current.code, liveTask.code)
    ) {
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

  function enqueueMutation<T>(run: () => Promise<T>): Promise<T> {
    const next = patchQueueRef.current.then(run, run);
    patchQueueRef.current = next.then(
      () => undefined,
      () => undefined
    );
    return next;
  }

  function patchField(patch: UpdateTaskInput): Promise<PatchFieldResult> {
    if (!liveTask) return Promise.resolve("error");
    const targetCode = liveTask.code;
    const fallbackUpdatedAt = liveTask.updatedAt;
    const prevDetail = detailTask;

    const prevDraftFields: Partial<SavedDraft> = {};
    if (
      savedDraftRef.current &&
      sameTaskCode(savedDraftRef.current.code, targetCode)
    ) {
      if (patch.title !== undefined) {
        prevDraftFields.title = savedDraftRef.current.title;
        savedDraftRef.current.title = patch.title;
      }
      if (patch.epic !== undefined) {
        prevDraftFields.epic = savedDraftRef.current.epic;
        savedDraftRef.current.epic = patch.epic;
      }
      if (patch.nextAction !== undefined) {
        prevDraftFields.nextAction = savedDraftRef.current.nextAction;
        savedDraftRef.current.nextAction = patch.nextAction;
      }
      if (patch.detailMd !== undefined) {
        prevDraftFields.detailMd = savedDraftRef.current.detailMd;
        savedDraftRef.current.detailMd = patch.detailMd;
      }
    }

    const rollbackDraftFields = () => {
      if (
        !savedDraftRef.current ||
        !sameTaskCode(savedDraftRef.current.code, targetCode)
      ) {
        return;
      }
      if (
        patch.title !== undefined &&
        prevDraftFields.title !== undefined &&
        savedDraftRef.current.title === patch.title
      ) {
        savedDraftRef.current.title = prevDraftFields.title;
      }
      if (
        patch.epic !== undefined &&
        "epic" in prevDraftFields &&
        savedDraftRef.current.epic === patch.epic
      ) {
        savedDraftRef.current.epic = prevDraftFields.epic ?? null;
      }
      if (
        patch.nextAction !== undefined &&
        prevDraftFields.nextAction !== undefined &&
        savedDraftRef.current.nextAction === patch.nextAction
      ) {
        savedDraftRef.current.nextAction = prevDraftFields.nextAction;
      }
      if (
        patch.detailMd !== undefined &&
        prevDraftFields.detailMd !== undefined &&
        savedDraftRef.current.detailMd === patch.detailMd
      ) {
        savedDraftRef.current.detailMd = prevDraftFields.detailMd;
      }
    };

    setDetailTask((prev) =>
      prev && sameTaskCode(prev.code, targetCode) ? { ...prev, ...patch } : prev
    );
    pendingPatchesRef.current += 1;

    const runQueued = async (): Promise<PatchFieldResult> => {
      const isStillActive = () =>
        sameTaskCode(activeTaskCodeRef.current, targetCode);

      if (isStillActive() && conflictRef.current) {
        pendingPatchesRef.current = Math.max(0, pendingPatchesRef.current - 1);
        rollbackDraftFields();
        return "conflict";
      }

      const expectedUpdatedAt = isStillActive()
        ? (latestUpdatedAtRef.current ?? fallbackUpdatedAt)
        : fallbackUpdatedAt;

      const patchWithVersion: UpdateTaskInput = {
        ...patch,
        ...(expectedUpdatedAt ? { expectedUpdatedAt } : {}),
      };

      try {
        const updated = await onPatchTask(targetCode, patchWithVersion, {
          rethrowConflict: true,
        });
        const remaining = isStillActive()
          ? Math.max(0, pendingPatchesRef.current - 1)
          : 0;
        if (isStillActive()) {
          pendingPatchesRef.current = remaining;
        }

        if (updated) {
          if (isStillActive()) {
            latestUpdatedAtRef.current = updated.updatedAt;
            conflictRef.current = false;
            setHasConflict(false);
            setConflictTask(null);
            setDetailTask((prev) => {
              if (!prev || !sameTaskCode(prev.code, targetCode)) return prev;
              if (remaining > 0) {
                return {
                  ...prev,
                  updatedAt: updated.updatedAt,
                  quadrant: updated.quadrant,
                  isBlocked: updated.isBlocked,
                };
              }
              return updated;
            });
            if (
              savedDraftRef.current &&
              sameTaskCode(savedDraftRef.current.code, targetCode)
            ) {
              if (
                patch.title !== undefined &&
                savedDraftRef.current.title === patch.title
              ) {
                savedDraftRef.current.title = updated.title;
                if (draftValuesRef.current.title.trim() === updated.title) {
                  dirtyFieldsRef.current.delete("title");
                }
              }
              if (
                patch.epic !== undefined &&
                savedDraftRef.current.epic === patch.epic
              ) {
                savedDraftRef.current.epic = updated.epic ?? null;
                if (
                  (draftValuesRef.current.epic.trim() || null) ===
                  (updated.epic ?? null)
                ) {
                  dirtyFieldsRef.current.delete("epic");
                }
              }
              if (
                patch.nextAction !== undefined &&
                savedDraftRef.current.nextAction === patch.nextAction
              ) {
                savedDraftRef.current.nextAction = (
                  updated.nextAction ?? ""
                ).trim();
                if (
                  draftValuesRef.current.nextAction.trim() ===
                  (updated.nextAction ?? "").trim()
                ) {
                  dirtyFieldsRef.current.delete("nextAction");
                }
              }
              if (
                patch.detailMd !== undefined &&
                savedDraftRef.current.detailMd === patch.detailMd
              ) {
                const updatedMd = updated.detailMd ?? updated.description ?? "";
                savedDraftRef.current.detailMd = updatedMd;
                if (draftValuesRef.current.detailMd === updatedMd) {
                  dirtyFieldsRef.current.delete("detailMd");
                }
              }
            }
          }
          return "ok";
        }

        if (isStillActive()) {
          rollbackDraftFields();
          if (remaining === 0) {
            setDetailTask((prev) =>
              prev && sameTaskCode(prev.code, targetCode) ? prevDetail : prev
            );
          }
        }
        return "error";
      } catch (err) {
        if (isStillActive()) {
          pendingPatchesRef.current = Math.max(
            0,
            pendingPatchesRef.current - 1
          );
          rollbackDraftFields();
        }
        if (isConflictError(err)) {
          const latest = err.details?.currentTask as Task | undefined;
          if (isStillActive()) {
            conflictRef.current = true;
            setHasConflict(true);
            setConflictTask(latest ?? null);
            setDetailTask((prev) =>
              prev && sameTaskCode(prev.code, targetCode) ? prevDetail : prev
            );
          }
          return "conflict";
        }
        if (isStillActive() && pendingPatchesRef.current === 0) {
          setDetailTask((prev) =>
            prev && sameTaskCode(prev.code, targetCode) ? prevDetail : prev
          );
        }
        return "error";
      }
    };

    return enqueueMutation(runQueued);
  }

  async function handleReloadLatest() {
    if (!taskCode || reloadingLatest) return;
    setReloadingLatest(true);
    try {
      const { task, notes: fetchedNotes, attachments } =
        await api.getTaskDetail(taskCode);
      if (!sameTaskCode(activeTaskCodeRef.current, taskCode)) return;
      applyFreshDetail(task, fetchedNotes);
      setAttachments(attachments);
      onRefreshWorkspace?.();
    } catch (err) {
      if (conflictTask && sameTaskCode(conflictTask.code, taskCode)) {
        applyFreshDetail(conflictTask);
        onRefreshWorkspace?.();
      } else if (!isUnauthorizedError(err)) {
        toast.error(getErrorMessage(err, t("detail.loadError")));
      }
    } finally {
      setReloadingLatest(false);
    }
  }

  function handleSaveTitle() {
    const saved = getBaselineDraft();
    if (!liveTask || !saved) return;
    const trimmed = title.trim();
    if (!trimmed) {
      setTitle(saved.title);
      dirtyFieldsRef.current.delete("title");
      return;
    }
    if (trimmed !== saved.title) {
      void patchField({ title: trimmed });
    } else {
      dirtyFieldsRef.current.delete("title");
    }
  }

  function handleSaveEpic() {
    const saved = getBaselineDraft();
    if (!liveTask || !saved) return;
    const next = epic.trim() || null;
    if (saved.epic !== next) {
      void patchField({ epic: next });
    } else {
      dirtyFieldsRef.current.delete("epic");
    }
  }

  function handleSaveNextAction() {
    const saved = getBaselineDraft();
    if (!liveTask || !saved) return;
    const next = nextAction.trim();
    if (saved.nextAction !== next) {
      void patchField({ nextAction: next });
    } else {
      dirtyFieldsRef.current.delete("nextAction");
    }
  }

  function handleSaveDetailMd() {
    if (!detailLoaded) return;
    const saved = getBaselineDraft();
    if (!liveTask || !saved) return;
    if (saved.detailMd !== detailMd) {
      void patchField({ detailMd });
    } else {
      dirtyFieldsRef.current.delete("detailMd");
    }
  }

  async function flushPendingDrafts(): Promise<PatchFieldResult> {
    if (hasConflict || conflictRef.current) return "ok";
    if (detailUploadRef.current) {
      const result = await detailUploadRef.current;
      if (result !== "ok") return result;
    }
    const saved = getBaselineDraft();
    if (!liveTask || !saved) return "ok";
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
    const currentMd = draftValuesRef.current.detailMd;
    if (detailLoaded && currentMd !== saved.detailMd) {
      patch.detailMd = currentMd;
    }
    if (Object.keys(patch).length > 0) {
      return await patchField(patch);
    }
    await patchQueueRef.current;
    return conflictRef.current ? "conflict" : "ok";
  }

  async function handleRequestClose() {
    const result = await flushPendingDrafts();
    if (result !== "ok") return;
    onClose();
  }

  function recordActivity(
    code: string,
    { taskUpdatedAt, note, attachment }: {
      taskUpdatedAt: string;
      note?: TaskNote | null;
      attachment?: TaskAttachment;
    }
  ) {
    if (sameTaskCode(activeTaskCodeRef.current, code)) {
      if (note) setNotes((prev) => [note, ...prev]);
      if (attachment) setAttachments((prev) => [...prev, attachment]);
      if (!latestUpdatedAtRef.current || taskUpdatedAt > latestUpdatedAtRef.current) {
        latestUpdatedAtRef.current = taskUpdatedAt;
        setDetailTask((prev) =>
          prev && sameTaskCode(prev.code, code)
            ? { ...prev, updatedAt: taskUpdatedAt }
            : prev
        );
      }
    }
    onTaskUpdatedAtChange?.(code, taskUpdatedAt);
  }

  async function uploadImage(code: string, file: File, note?: string) {
    if (!IMAGE_TYPES.includes(file.type)) {
      throw new Error(t("image.unsupported"));
    }
    const compressed = await compressImageForUpload(file);
    if (storage && compressed.size > storage.maxBytes) {
      throw new Error(
        t("image.tooLarge", { size: formatFileSize(storage.maxBytes, locale) })
      );
    }
    const result = await api.uploadTaskAttachment(
      code,
      compressed,
      note === undefined ? undefined : { note: note || compressed.name }
    );
    recordActivity(code, result);
    return result.attachment;
  }

  function handleAddNote(content: string, file?: File): Promise<boolean> {
    if (!liveTask) return Promise.resolve(false);
    const code = liveTask.code;
    return enqueueMutation(async () => {
      try {
        if (file) {
          await uploadImage(code, file, content);
        } else {
          recordActivity(code, await api.addTaskNote(code, content));
        }
        return true;
      } catch (err) {
        if (!isUnauthorizedError(err)) {
          toast.error(
            getErrorMessage(err, t(file ? "image.uploadError" : "detail.addNoteError"))
          );
        }
        return false;
      }
    });
  }

  const storageEnabled = !!storage?.enabled && !loading && detailLoaded;
  const canInsertImage = storageEnabled && !uploading && !hasConflict;

  function insertDescriptionImage(file: File) {
    if (!liveTask || !canInsertImage || detailUploadRef.current) return;
    const code = liveTask.code;
    const editor = detailEditorRef.current;
    const start = editor?.selectionStart ?? detailMd.length;
    const end = editor?.selectionEnd ?? start;
    setUploading(true);

    // Queue the upload with other writes, then enqueue its Markdown patch
    // separately so it uses the version returned by the upload.
    const upload = enqueueMutation(async () => {
      if (conflictRef.current) return null;
      return uploadImage(code, file);
    });
    const pending = upload
      .then((attachment): Promise<PatchFieldResult> | PatchFieldResult => {
        if (!attachment) return "conflict";
        if (
          !sameTaskCode(activeTaskCodeRef.current, code) ||
          detailUploadRef.current !== pending
        ) {
          return "error";
        }
        const md = draftValuesRef.current.detailMd;
        const snippet = `\n${attachmentMarkdown(attachment)}\n`;
        // Do not replace text typed while the upload was in flight.
        const from = md === detailMd
          ? start
          : (detailEditorRef.current?.selectionStart ?? md.length);
        const to = md === detailMd ? end : from;
        const nextMd = md.slice(0, from) + snippet + md.slice(to);
        draftValuesRef.current.detailMd = nextMd;
        dirtyFieldsRef.current.add("detailMd");
        setDetailMd(nextMd);
        setDescTab("edit");
        requestAnimationFrame(() => {
          const input = detailEditorRef.current;
          if (!input || input.value !== nextMd) return;
          const caret = from + snippet.length;
          input.setSelectionRange(caret, caret);
          if (!document.activeElement?.matches("input, textarea")) input.focus();
        });
        return patchField({ detailMd: nextMd });
      })
      .catch((err): PatchFieldResult => {
        if (!isUnauthorizedError(err)) {
          toast.error(getErrorMessage(err, t("image.uploadError")));
        }
        return "error";
      })
      .finally(() => {
        if (detailUploadRef.current === pending) {
          detailUploadRef.current = null;
          setUploading(false);
        }
      });
    detailUploadRef.current = pending;
  }

  function handleDragOver(e: React.DragEvent) {
    if (!e.dataTransfer.types.includes("Files")) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = canInsertImage ? "copy" : "none";
  }

  function handleDrop(e: React.DragEvent) {
    if (!e.dataTransfer.files.length) return;
    e.preventDefault();
    insertDescriptionImage(e.dataTransfer.files[0]);
  }

  async function copyMarkdown(attachment: TaskAttachment) {
    try {
      await navigator.clipboard.writeText(attachmentMarkdown(attachment));
      toast.success(t("image.copied"));
    } catch {
      toast.error(t("image.copyFailed"));
    }
  }

  async function deleteAttachment(attachment: TaskAttachment) {
    const ok = await confirm({
      title: t("image.deleteTitle", { name: attachment.filename }),
      detail: t("image.deleteDetail"),
      confirmText: t("common.delete"),
    });
    if (!ok) return;
    const code = attachment.taskCode;
    await enqueueMutation(async () => {
      try {
        await api.deleteAttachment(attachment.id);
      } catch (err) {
        if (!isUnauthorizedError(err)) {
          toast.error(getErrorMessage(err, t("image.deleteError")));
        }
        return;
      }
      if (!sameTaskCode(activeTaskCodeRef.current, code)) return;
      setAttachments((prev) => prev.filter((item) => item.id !== attachment.id));
      // DELETE advances the task version but only returns { ok: true }.
      try {
        const { task } = await api.getTaskDetail(code);
        if (task.updatedAt) recordActivity(code, { taskUpdatedAt: task.updatedAt });
      } catch {
        onRefreshWorkspace?.();
      }
    });
  }

  async function handleDeleteNote(noteId: string): Promise<void> {
    if (!liveTask) return;
    const prevNotes = notes;
    setNotes((prev) => prev.filter((n) => n.id !== noteId));
    try {
      await api.deleteTaskNote(liveTask.code, noteId);
    } catch (err) {
      setNotes(prevNotes);
      if (!isUnauthorizedError(err)) {
        toast.error(getErrorMessage(err, t("detail.deleteNoteError")));
      }
    }
  }

  async function handleArchive() {
    if (!liveTask) return;
    const result = await flushPendingDrafts();
    if (result !== "ok") return;
    const updated = await onArchiveTask(liveTask.code, true);
    if (updated) onClose();
  }

  async function handleRestore() {
    if (!liveTask) return;
    const targetCode = liveTask.code;
    await patchQueueRef.current;
    const updated = await onArchiveTask(targetCode, false);
    if (updated && sameTaskCode(activeTaskCodeRef.current, targetCode)) {
      latestUpdatedAtRef.current = updated.updatedAt;
      setDetailTask((prev) => {
        if (!prev || !sameTaskCode(prev.code, targetCode)) return prev;
        return {
          ...updated,
          detailMd:
            updated.detailMd !== undefined ? updated.detailMd : prev.detailMd,
        };
      });
    }
  }

  async function handleDelete() {
    if (!liveTask) return;
    const ok = await confirm({
      title: t("detail.deleteTaskTitle", { code: liveTask.code }),
      detail: t("detail.deleteTaskDetail"),
      confirmText: t("common.delete"),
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
        ref={sheetContentRef}
        tabIndex={-1}
        hideClose
        onOpenAutoFocus={(e) => {
          e.preventDefault();
          sheetContentRef.current?.focus();
        }}
        className="w-full sm:max-w-[560px] border-l border-line-strong bg-surface-elevated p-0 shadow-[var(--wlp-shadow-sheet)]"
      >
        <SheetTitle className="sr-only">
          {liveTask
            ? `${liveTask.code} ${liveTask.title}`
            : t("detail.taskFallbackTitle")}
        </SheetTitle>
        <SheetDescription className="sr-only">
          {liveTask?.code ?? ""}
        </SheetDescription>

        {liveTask ? (
          <div className="flex h-full flex-col">
            {/* Top header */}
            <div className="flex items-center justify-between gap-2 border-b border-line px-5 pt-[calc(0.75rem+env(safe-area-inset-top))] pb-3">
              <div className="flex items-center gap-2 min-w-0">
                {projects.length > 0 ? (
                  <Select
                    value={liveTask.projectId}
                    onValueChange={(nextProjectId) => {
                      if (nextProjectId !== liveTask.projectId) {
                        void patchField({ projectId: nextProjectId });
                      }
                    }}
                  >
                    <SelectTrigger
                      aria-label={t("detail.selectProjectAria")}
                      className="h-6.5 w-auto max-w-[150px] border-transparent bg-transparent px-1.5 text-[12px] text-fg-muted shadow-none hover:bg-surface-hover hover:text-fg focus:border-transparent"
                    >
                      <SelectValue>
                        <span className="inline-flex items-center gap-1.5 min-w-0">
                          <span
                            className="h-1.5 w-1.5 rounded-full shrink-0 opacity-80"
                            style={{
                              backgroundColor: project?.color || "var(--wlp-text-muted)",
                            }}
                          />
                          <span className="truncate">
                            {project?.name ?? liveTask.projectId}
                          </span>
                        </span>
                      </SelectValue>
                    </SelectTrigger>
                    <SelectContent>
                      {projects.map((p) => (
                        <SelectItem key={p.id} value={p.id}>
                          <span className="inline-flex items-center gap-2">
                            <span
                              className="h-1.5 w-1.5 rounded-full shrink-0"
                              style={{ backgroundColor: p.color || "var(--wlp-text-muted)" }}
                            />
                            <span className="truncate">{p.name}</span>
                          </span>
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                ) : (
                  project && (
                    <span className="inline-flex items-center gap-1.5 text-[12px] text-fg-muted">
                      <span
                        className="h-1.5 w-1.5 rounded-full opacity-75"
                        style={{ backgroundColor: project.color || "var(--wlp-text-muted)" }}
                      />
                      <span className="max-w-[110px] truncate">
                        {project.name}
                      </span>
                    </span>
                  )
                )}
                <span className="font-mono text-[12px] text-fg-muted shrink-0">
                  {liveTask.code}
                </span>
                <QuadrantPill quadrant={quadrant} />
                {liveTask.isBlocked && (
                  <Lock className="h-3 w-3 shrink-0 text-danger" />
                )}
                {liveTask.archivedAt && (
                  <span className="text-[11.5px] font-medium text-fg-muted shrink-0">
                    {t("common.archived")}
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
                          aria-label={t("common.restore")}
                          className="text-fg-muted hover:text-fg"
                        >
                          <ArchiveRestore className="h-3.5 w-3.5" />
                        </Button>
                      </TooltipTrigger>
                      <TooltipContent>{t("common.restore")}</TooltipContent>
                    </Tooltip>

                    <Tooltip>
                      <TooltipTrigger asChild>
                        <Button
                          size="icon-sm"
                          variant="ghost"
                          onClick={() => void handleDelete()}
                          aria-label={t("common.permanentDelete")}
                          className="text-fg-muted hover:text-danger"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </Button>
                      </TooltipTrigger>
                      <TooltipContent>
                        {t("common.permanentDelete")}
                      </TooltipContent>
                    </Tooltip>
                  </>
                ) : (
                  <Tooltip>
                    <TooltipTrigger asChild>
                      <Button
                        size="icon-sm"
                        variant="ghost"
                        onClick={() => void handleArchive()}
                        aria-label={t("common.archive")}
                        className="text-fg-muted hover:text-fg"
                      >
                        <Archive className="h-3.5 w-3.5" />
                      </Button>
                    </TooltipTrigger>
                    <TooltipContent>{t("common.archive")}</TooltipContent>
                  </Tooltip>
                )}

                <Button
                  size="icon-sm"
                  variant="ghost"
                  onClick={() => void handleRequestClose()}
                  aria-label={t("common.close")}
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
                        {getBucketLabel(b, locale)}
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
                        {getUrgencyLabel(u, locale)}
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
                      {getTaskTypeLabel(liveTask.type, locale)}
                    </span>
                  </SelectValue>
                </SelectTrigger>
                <SelectContent>
                  {TASK_TYPES.map((item) => (
                    <SelectItem key={item} value={item}>
                      <span className="inline-flex items-center gap-2">
                        <TaskTypeIcon type={item} className="h-3.5 w-3.5" />
                        {getTaskTypeLabel(item, locale)}
                      </span>
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>

            {/* Optimistic Lock 409 Conflict Banner */}
            {hasConflict && (
              <div
                role="alert"
                className="flex items-center justify-between gap-3 border-b border-line bg-surface-secondary px-5 py-2.5 text-[12px]"
              >
                <div className="flex min-w-0 items-center gap-2 text-fg">
                  <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-warning" />
                  <span className="leading-snug">
                    {t("detail.conflictBanner")}
                  </span>
                </div>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={reloadingLatest}
                  onClick={() => void handleReloadLatest()}
                  className="h-7 shrink-0 px-2.5 text-[11.5px]"
                >
                  <RefreshCw
                    className={cn(
                      "h-3 w-3",
                      reloadingLatest && "animate-spin"
                    )}
                  />
                  <span>
                    {reloadingLatest
                      ? t("detail.reloading")
                      : t("detail.reloadLatest")}
                  </span>
                </Button>
              </div>
            )}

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
                placeholder={t("detail.titlePlaceholder")}
              />

              {/* Flat Metadata Rows (Epic, Tags, Dependencies, External Refs) */}
              <TaskMetaSection
                key={liveTask.code}
                task={liveTask}
                allTasks={allTasks}
                epic={epic}
                onChangeEpic={(value) => {
                  dirtyFieldsRef.current.add("epic");
                  setEpic(value);
                }}
                onSaveEpic={handleSaveEpic}
                onPatchField={patchField}
              />

              {/* Next Action (multi-line compact Textarea) */}
              <div className="space-y-1.5">
                <label className="text-[11.5px] font-medium text-fg-muted">
                  {t("detail.nextAction")}
                </label>
                <Textarea
                  rows={2}
                  value={nextAction}
                  onChange={(e) => {
                    dirtyFieldsRef.current.add("nextAction");
                    setNextAction(e.target.value);
                  }}
                  onBlur={handleSaveNextAction}
                  placeholder={t("detail.nextActionPlaceholder")}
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
                  <div className="flex items-center gap-1.5">
                    <span className="mr-auto text-[11.5px] font-medium text-fg-muted">
                      {t("detail.description")}
                    </span>
                    {storageEnabled && (
                      <>
                        <input
                          ref={imagePickerRef}
                          type="file"
                          accept={IMAGE_TYPES.join(",")}
                          hidden
                          onChange={(e) => {
                            const file = e.target.files?.[0];
                            if (file) insertDescriptionImage(file);
                            e.target.value = "";
                          }}
                        />
                        <Button
                          type="button"
                          size="icon-sm"
                          variant="ghost"
                          className="text-fg-muted"
                          disabled={!canInsertImage}
                          title={t(uploading ? "image.uploading" : "image.upload")}
                          aria-label={t(uploading ? "image.uploading" : "image.upload")}
                          onClick={() => imagePickerRef.current?.click()}
                        >
                          {uploading ? (
                            <LoaderCircle className="h-4 w-4 animate-spin" />
                          ) : (
                            <ImagePlus className="h-4 w-4" />
                          )}
                        </Button>
                      </>
                    )}
                    <TabsList>
                      <TabsTrigger value="edit" disabled={!detailLoaded}>
                        {t("detail.tabEdit")}
                      </TabsTrigger>
                      <TabsTrigger value="preview">
                        {t("detail.tabPreview")}
                      </TabsTrigger>
                    </TabsList>
                  </div>

                  <TabsContent value="edit" className="mt-1.5">
                    <Textarea
                      ref={detailEditorRef}
                      value={detailMd}
                      disabled={!detailLoaded}
                      onPaste={(e) => {
                        if (!storageEnabled) return;
                        const file = clipboardImage(e.clipboardData);
                        if (!file) return;
                        e.preventDefault();
                        insertDescriptionImage(file);
                      }}
                      onDragOver={handleDragOver}
                      onDrop={handleDrop}
                      onChange={(e) => {
                        dirtyFieldsRef.current.add("detailMd");
                        setDetailMd(e.target.value);
                      }}
                      onBlur={handleSaveDetailMd}
                      placeholder={t("detail.markdown")}
                      className="min-h-[150px] font-mono text-[12.5px] leading-relaxed"
                    />
                  </TabsContent>

                  <TabsContent value="preview" className="mt-1.5">
                    <div
                      onDragOver={handleDragOver}
                      onDrop={handleDrop}
                      onDoubleClick={() => {
                        if (detailLoaded) setDescTab("edit");
                      }}
                      className="min-h-[96px] rounded-md border border-line bg-surface-secondary/60 p-3"
                    >
                      {!detailLoaded ? (
                        loading ? (
                          <div
                            className="space-y-2 py-1"
                            aria-label={t("detail.loadingDetailAria")}
                          >
                            <div className="h-3.5 w-3/4 rounded bg-surface-hover animate-pulse" />
                            <div className="h-3.5 w-1/2 rounded bg-surface-hover animate-pulse" />
                          </div>
                        ) : (
                          <p className="text-[12.5px] text-fg-subtle">
                            {t("detail.detailNotLoaded")}
                          </p>
                        )
                      ) : (
                        <MarkdownPreview content={detailMd} attachments={attachments} />
                      )}
                    </div>
                  </TabsContent>
                </Tabs>
              </div>

              {attachments.length > 0 && (
                <section className="space-y-2">
                  <h3 className="text-[11.5px] font-medium text-fg-muted">
                    {t("image.attachments")}
                  </h3>
                  <div className="flex flex-wrap gap-2">
                    {attachments.map((item) => (
                      <div key={item.id} className="flex w-24 flex-col gap-0.5">
                        <ImageLightbox
                          src={item.url}
                          filename={item.filename}
                          sizeBytes={item.sizeBytes}
                          thumbnailClassName="h-16 w-24"
                        />
                        <div className="flex items-center justify-between">
                          <span
                            title={item.filename}
                            className="min-w-0 truncate text-[11px] text-fg-muted"
                          >
                            {item.filename}
                          </span>
                          <Button
                            type="button"
                            variant="ghost"
                            size="icon-sm"
                            className="h-6 w-6 shrink-0 text-fg-muted"
                            title={t("image.copyMarkdown")}
                            aria-label={t("image.copyMarkdown")}
                            onClick={() => void copyMarkdown(item)}
                          >
                            <Copy className="h-3 w-3" />
                          </Button>
                          <Button
                            type="button"
                            variant="ghost"
                            size="icon-sm"
                            className="h-6 w-6 shrink-0 text-fg-muted hover:text-danger"
                            title={t("image.delete")}
                            aria-label={t("image.delete")}
                            onClick={() => void deleteAttachment(item)}
                          >
                            <Trash2 className="h-3 w-3" />
                          </Button>
                        </div>
                      </div>
                    ))}
                  </div>
                </section>
              )}

              {/* Progress Notes Stream */}
              <TaskNotesList
                notes={notes}
                attachments={attachments}
                loading={loading}
                onDeleteNote={handleDeleteNote}
              />
            </div>

            {/* Bottom Note Composer */}
            <TaskNoteComposer
              key={liveTask.code}
              storageEnabled={storageEnabled}
              onAddNote={handleAddNote}
              onBusyChange={handleNoteBusyChange}
            />
          </div>
        ) : (
          taskCode && (
            <div className="flex h-full flex-col">
              <div className="flex items-center justify-between gap-2 border-b border-line px-5 pt-[calc(0.75rem+env(safe-area-inset-top))] pb-3">
                <span className="font-mono text-[12px] text-fg-muted truncate">
                  {taskCode}
                </span>
                <Button
                  size="icon-sm"
                  variant="ghost"
                  onClick={onClose}
                  aria-label={t("common.close")}
                  className="text-fg-muted hover:text-fg shrink-0"
                >
                  <X className="h-4 w-4" />
                </Button>
              </div>
              <div className="flex flex-1 flex-col items-center justify-center gap-3 px-6 text-center">
                {loading && !loadFailed ? (
                  <div
                    className="w-full max-w-xs space-y-2.5"
                    aria-label={t("detail.loadingDetailAria")}
                  >
                    <div className="h-4 w-2/3 rounded bg-surface-hover animate-pulse" />
                    <div className="h-3 w-full rounded bg-surface-hover animate-pulse" />
                    <div className="h-3 w-1/2 rounded bg-surface-hover animate-pulse" />
                  </div>
                ) : (
                  <>
                    <p className="text-[13px] text-fg-muted">
                      {t("detail.loadError")}
                    </p>
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      onClick={onClose}
                    >
                      {t("common.close")}
                    </Button>
                  </>
                )}
              </div>
            </div>
          )
        )}
      </SheetContent>
    </Sheet>
  );
}
