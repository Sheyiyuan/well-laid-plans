import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { getErrorMessage, isUnauthorizedError } from "@/lib/api";
import { PROJECT_COLORS } from "@/lib/constants";
import { cn } from "@/lib/utils";

interface CreateProjectDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onCreate: (input: {
    name: string;
    color: string;
    prefix?: string;
  }) => Promise<void>;
}

export function CreateProjectDialog({
  open,
  onOpenChange,
  onCreate,
}: CreateProjectDialogProps) {
  const [name, setName] = useState("");
  const [prefix, setPrefix] = useState("");
  const [color, setColor] = useState(PROJECT_COLORS[0]);
  const [error, setError] = useState("");
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    if (open) {
      setName("");
      setPrefix("");
      setColor(PROJECT_COLORS[0]);
      setError("");
    }
  }, [open]);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    const trimmed = name.trim();
    if (!trimmed || submitting) return;
    setError("");
    setSubmitting(true);
    try {
      const normalizedPrefix = prefix.trim().toUpperCase();
      await onCreate({
        name: trimmed,
        color,
        ...(normalizedPrefix ? { prefix: normalizedPrefix } : {}),
      });
      onOpenChange(false);
    } catch (err) {
      if (!isUnauthorizedError(err)) {
        setError(getErrorMessage(err, "创建项目失败"));
      }
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-[380px]">
        <DialogHeader>
          <DialogTitle>新建项目</DialogTitle>
        </DialogHeader>

        <form onSubmit={handleSubmit} className="space-y-3.5">
          <div className="grid grid-cols-3 gap-2">
            <Input
              value={name}
              onChange={(e) => {
                setName(e.target.value);
                if (error) setError("");
              }}
              placeholder="项目名称"
              autoFocus
              className="col-span-2"
            />
            <Input
              value={prefix}
              onChange={(e) => {
                setPrefix(e.target.value);
                if (error) setError("");
              }}
              placeholder="前缀（可选）"
              maxLength={6}
              className="font-mono uppercase"
            />
          </div>

          <div className="flex items-center gap-2">
            {PROJECT_COLORS.map((hex) => (
              <button
                key={hex}
                type="button"
                onClick={() => setColor(hex)}
                aria-label={hex}
                className={cn(
                  "h-6 w-6 rounded-full transition-transform duration-150 cursor-pointer",
                  color === hex
                    ? "scale-110 ring-2 ring-offset-2 ring-offset-surface-elevated ring-fg"
                    : "hover:scale-105"
                )}
                style={{ backgroundColor: hex }}
              />
            ))}
          </div>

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
            <Button type="submit" disabled={!name.trim() || submitting}>
              创建
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
