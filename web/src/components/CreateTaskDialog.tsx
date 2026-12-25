import { useEffect, useState } from "react";
import { StatusGlyph, TaskTypeIcon } from "@/components/TaskIcons";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { getErrorMessage, isUnauthorizedError } from "@/lib/api";
import {
  BUCKET_META,
  BUCKETS,
  PRIORITIES,
  PRIORITY_META,
  TASK_TYPE_META,
  TASK_TYPES,
  URGENCIES,
  URGENCY_META,
} from "@/lib/constants";
import type {
  Bucket,
  CreateTaskInput,
  Priority,
  Project,
  TaskType,
  Urgency,
} from "@/lib/types";
import { cn } from "@/lib/utils";

interface CreateTaskDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  projects: Project[];
  defaultProjectId?: string;
  onCreate: (input: CreateTaskInput) => Promise<void>;
}

export function CreateTaskDialog({
  open,
  onOpenChange,
  projects,
  defaultProjectId,
  onCreate,
}: CreateTaskDialogProps) {
  const [projectId, setProjectId] = useState("");
  const [title, setTitle] = useState("");
  const [type, setType] = useState<TaskType>("feature");
  const [bucket, setBucket] = useState<Bucket>("ready");
  const [priority, setPriority] = useState<Priority>("P1");
  const [urgency, setUrgency] = useState<Urgency>("normal");
  const [epic, setEpic] = useState("");
  const [tagsRaw, setTagsRaw] = useState("");
  const [nextAction, setNextAction] = useState("");
  const [detailMd, setDetailMd] = useState("");
  const [error, setError] = useState("");
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    if (open) {
      setProjectId(defaultProjectId ?? projects[0]?.id ?? "");
      setTitle("");
      setType("feature");
      setBucket("ready");
      setPriority("P1");
      setUrgency("normal");
      setEpic("");
      setTagsRaw("");
      setNextAction("");
      setDetailMd("");
      setError("");
    }
  }, [open, defaultProjectId, projects]);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    const trimmedTitle = title.trim();
    const resolvedProject = projectId || projects[0]?.id;
    if (!trimmedTitle || !resolvedProject || submitting) return;

    const tags = tagsRaw
      .split(/[,，\s]+/)
      .map((s) => s.trim().replace(/^#/, ""))
      .filter(Boolean);

    setError("");
    setSubmitting(true);
    try {
      await onCreate({
        projectId: resolvedProject,
        title: trimmedTitle,
        type,
        bucket,
        priority,
        urgency,
        epic: epic.trim() || null,
        tags,
        nextAction: nextAction.trim(),
        detailMd: detailMd.trim(),
      });
      onOpenChange(false);
    } catch (err) {
      if (!isUnauthorizedError(err)) {
        setError(getErrorMessage(err, "创建需求失败"));
      }
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-[520px]">
        <DialogHeader>
          <DialogTitle>新建需求</DialogTitle>
        </DialogHeader>

        <form onSubmit={handleSubmit} className="space-y-3">
          <Input
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            placeholder="标题"
            autoFocus
            className="h-9 text-[14px] font-medium"
          />

          {projects.length === 0 && (
            <div className="rounded-md border border-line-strong bg-surface-secondary px-3 py-2 text-[12px] text-fg-secondary">
              当前还没有项目，请先在左侧边栏新建一个项目后再创建需求。
            </div>
          )}

          <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
            <Select
              value={projectId}
              onValueChange={setProjectId}
              disabled={projects.length === 0}
            >
              <SelectTrigger>
                <SelectValue placeholder={projects.length === 0 ? "暂无项目" : "项目"} />
              </SelectTrigger>
              <SelectContent>
                {projects.map((p) => (
                  <SelectItem key={p.id} value={p.id}>
                    <span className="inline-flex items-center gap-2">
                      <span
                        className="h-1.5 w-1.5 rounded-full"
                        style={{ backgroundColor: p.color || "#52525B" }}
                      />
                      {p.name}
                    </span>
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>

            <Select value={type} onValueChange={(v) => setType(v as TaskType)}>
              <SelectTrigger>
                <SelectValue />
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

            <Select
              value={bucket}
              onValueChange={(v) => setBucket(v as Bucket)}
            >
              <SelectTrigger>
                <SelectValue />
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

            <Select
              value={priority}
              onValueChange={(v) => setPriority(v as Priority)}
            >
              <SelectTrigger>
                <SelectValue />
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

            <Select
              value={urgency}
              onValueChange={(v) => setUrgency(v as Urgency)}
            >
              <SelectTrigger>
                <SelectValue />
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

            <Input
              value={epic}
              onChange={(e) => setEpic(e.target.value)}
              placeholder="系列"
            />
          </div>

          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            <Input
              value={tagsRaw}
              onChange={(e) => setTagsRaw(e.target.value)}
              placeholder="标签（空格或逗号分隔）"
            />
            <Input
              value={nextAction}
              onChange={(e) => setNextAction(e.target.value)}
              placeholder="下一步"
            />
          </div>

          <Textarea
            value={detailMd}
            onChange={(e) => setDetailMd(e.target.value)}
            placeholder="详情（Markdown）"
            className="min-h-[88px]"
          />

          <div className="h-5 truncate text-[12px] font-medium text-danger">
            {error}
          </div>

          <DialogFooter>
            <Button
              type="button"
              variant="ghost"
              onClick={() => onOpenChange(false)}
            >
              取消
            </Button>
            <Button
              type="submit"
              disabled={!title.trim() || !projectId || submitting}
            >
              创建
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
