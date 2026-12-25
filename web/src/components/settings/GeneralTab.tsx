import { useEffect, useRef, useState } from "react";
import { Check, Download, Upload } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useConfirm } from "@/components/ui/confirm-dialog";
import { Input } from "@/components/ui/input";
import { useToast } from "@/components/ui/toast";
import { api, getErrorMessage, isUnauthorizedError } from "@/lib/api";
import { t as translateCurrent, useI18n, type Locale } from "@/lib/i18n";
import { THEMES, useTheme } from "@/lib/theme";
import { cn } from "@/lib/utils";

interface PendingImport {
  fileName: string;
  data: Record<string, unknown>;
  projectCount: number;
  taskCount: number;
  noteCount: number;
}

interface GeneralTabProps {
  open: boolean;
  onDataChanged: () => void;
}

const LANGUAGE_OPTIONS: ReadonlyArray<{ id: Locale; label: string }> = [
  { id: "zh-CN", label: "简体中文" },
  { id: "en", label: "English" },
];

export function GeneralTab({ open, onDataChanged }: GeneralTabProps) {
  const confirm = useConfirm();
  const toast = useToast();
  const [theme, setTheme] = useTheme();
  const { locale, setLocale, t } = useI18n();
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const [autoArchiveDays, setAutoArchiveDays] = useState(0);
  const [savingSettings, setSavingSettings] = useState(false);
  const [settingsSaved, setSettingsSaved] = useState(false);

  const [exporting, setExporting] = useState(false);
  const [pendingImport, setPendingImport] = useState<PendingImport | null>(null);
  const [importing, setImporting] = useState(false);
  const [importError, setImportError] = useState("");
  const [importSuccess, setImportSuccess] = useState("");

  useEffect(() => {
    if (!open) return;
    setSettingsSaved(false);
    setPendingImport(null);
    setImportError("");
    setImportSuccess("");

    let cancelled = false;
    api
      .getSettings()
      .then((s) => {
        if (!cancelled) setAutoArchiveDays(s.autoArchiveDays ?? 0);
      })
      .catch((err) => {
        if (!cancelled && !isUnauthorizedError(err)) {
          toast.error(
            getErrorMessage(err, translateCurrent("settings.loadSettingsError"))
          );
        }
      });

    return () => {
      cancelled = true;
    };
  }, [open, toast]);

  async function handleSaveSettings(e: React.FormEvent) {
    e.preventDefault();
    if (savingSettings) return;
    const days = Math.max(0, Math.floor(Number(autoArchiveDays) || 0));
    setSavingSettings(true);
    setSettingsSaved(false);
    try {
      const updated = await api.updateSettings({ autoArchiveDays: days });
      setAutoArchiveDays(updated.autoArchiveDays);
      setSettingsSaved(true);
      window.setTimeout(() => setSettingsSaved(false), 1800);
    } catch (err) {
      if (!isUnauthorizedError(err)) {
        toast.error(getErrorMessage(err, t("settings.saveSettingsError")));
      }
    } finally {
      setSavingSettings(false);
    }
  }

  async function handleExport() {
    if (exporting) return;
    setExporting(true);
    try {
      await api.exportSnapshot();
    } catch (err) {
      if (!isUnauthorizedError(err)) {
        toast.error(getErrorMessage(err, t("settings.exportError")));
      }
    } finally {
      setExporting(false);
    }
  }

  async function handleFileSelected(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;

    setImportError("");
    setImportSuccess("");

    try {
      const text = await file.text();
      const parsed: unknown = JSON.parse(text);
      if (
        !parsed ||
        typeof parsed !== "object" ||
        Array.isArray(parsed) ||
        !Array.isArray((parsed as Record<string, unknown>).projects) ||
        !Array.isArray((parsed as Record<string, unknown>).tasks)
      ) {
        setPendingImport(null);
        setImportError(t("settings.importInvalidFormat"));
        return;
      }

      const obj = parsed as Record<string, unknown>;
      const projectsArr = obj.projects as unknown[];
      const tasksArr = obj.tasks as unknown[];
      const notesArr = Array.isArray(obj.notes) ? obj.notes : [];

      setPendingImport({
        fileName: file.name,
        data: obj,
        projectCount: projectsArr.length,
        taskCount: tasksArr.length,
        noteCount: notesArr.length,
      });
    } catch {
      setPendingImport(null);
      setImportError(t("settings.importInvalidFormat"));
    }
  }

  async function handleExecuteImport(mode: "merge" | "replace") {
    if (!pendingImport || importing) return;

    if (mode === "replace") {
      const ok = await confirm({
        title: t("settings.importReplaceTitle"),
        detail: t("settings.importReplaceDetail"),
        confirmText: t("settings.importReplaceConfirm"),
      });
      if (!ok) return;
    }

    setImporting(true);
    setImportError("");
    setImportSuccess("");
    try {
      if (mode === "replace") {
        await api.exportSnapshot();
      }
      const res = await api.importSnapshot(pendingImport.data, mode);
      setPendingImport(null);
      setImportSuccess(
        t("settings.importSuccess", {
          projects: res.counts.projects,
          tasks: res.counts.tasks,
        })
      );
      api
        .getSettings()
        .then((s) => setAutoArchiveDays(s.autoArchiveDays ?? 0))
        .catch((err) => {
          if (!isUnauthorizedError(err)) {
            toast.error(
              getErrorMessage(err, t("settings.refreshSettingsError"))
            );
          }
        });
      onDataChanged();
    } catch (err) {
      if (!isUnauthorizedError(err)) {
        setImportError(getErrorMessage(err, t("settings.importError")));
      }
    } finally {
      setImporting(false);
    }
  }

  return (
    <div className="space-y-5 pt-1">
      {/* Theme Appearance */}
      <div className="space-y-2.5">
        <div className="text-[11.5px] font-medium text-fg-muted">
          {t("settings.appearance")}
        </div>
        <div
          role="group"
          aria-label={t("settings.appearanceGroupAria")}
          className="grid grid-cols-2 gap-2.5"
        >
          {THEMES.map((item) => {
            const active = theme === item.id;
            const p = item.preview;
            return (
              <button
                key={item.id}
                type="button"
                aria-pressed={active}
                onClick={() => setTheme(item.id)}
                className={cn(
                  "group flex flex-col rounded-lg border p-2 text-left transition-colors duration-150 cursor-pointer focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-primary",
                  active
                    ? "border-primary bg-surface-hover/55"
                    : "border-line bg-surface hover:border-line-strong hover:bg-surface-secondary/60"
                )}
              >
                {/* Miniature 2-pane UI preview */}
                <div
                  className="flex h-11 w-full overflow-hidden rounded-[5px] border"
                  style={{
                    backgroundColor: p.bg,
                    borderColor: p.border,
                  }}
                >
                  {/* Mini Sidebar */}
                  <div
                    className="flex w-[28%] shrink-0 flex-col justify-between border-r p-1.5"
                    style={{
                      backgroundColor: p.sidebar,
                      borderColor: p.border,
                    }}
                  >
                    <div className="space-y-1">
                      <span
                        className="block h-1 w-5 rounded-full opacity-75"
                        style={{ backgroundColor: p.text }}
                      />
                      <span
                        className="block h-1 w-7 rounded-full opacity-35"
                        style={{ backgroundColor: p.muted }}
                      />
                    </div>
                    <span
                      className="block h-1 w-4 rounded-full opacity-30"
                      style={{ backgroundColor: p.muted }}
                    />
                  </div>

                  {/* Mini Matrix Canvas */}
                  <div className="relative flex-1">
                    <span
                      className="absolute inset-y-1 left-1/2 w-px -translate-x-1/2"
                      style={{ backgroundColor: p.border }}
                    />
                    <span
                      className="absolute inset-x-1 top-1/2 h-px -translate-y-1/2"
                      style={{ backgroundColor: p.border }}
                    />
                    <span
                      className="absolute right-1.5 top-1.5 h-1.5 w-3.5 rounded-full"
                      style={{ backgroundColor: p.accent }}
                    />
                    <span
                      className="absolute left-[26%] top-[30%] h-1.5 w-1.5 rounded-full"
                      style={{ backgroundColor: p.types[0] }}
                    />
                    <span
                      className="absolute left-[66%] top-[32%] h-1.5 w-1.5 rounded-full"
                      style={{ backgroundColor: p.types[1] }}
                    />
                    <span
                      className="absolute left-[32%] top-[68%] h-1.5 w-1.5 rounded-full"
                      style={{ backgroundColor: p.types[2] }}
                    />
                    <span
                      className="absolute left-[72%] top-[66%] h-1.5 w-1.5 rounded-full"
                      style={{ backgroundColor: p.types[3] }}
                    />
                  </div>
                </div>

                {/* Label + Accent & Active Indicator (theme names stay English in all locales) */}
                <div className="mt-2 flex items-center justify-between gap-2 px-0.5">
                  <span className="truncate text-[12px] font-medium text-fg">
                    {item.name}
                  </span>
                  <span className="flex items-center gap-1.5 shrink-0">
                    <span
                      className="h-2 w-2 rounded-full"
                      style={{ backgroundColor: p.accent }}
                    />
                    <Check
                      className={cn(
                        "h-3 w-3 text-primary transition-opacity duration-150",
                        active ? "opacity-100" : "opacity-0"
                      )}
                    />
                  </span>
                </div>
              </button>
            );
          })}
        </div>
      </div>

      {/* Language Segmented Control */}
      <div className="flex items-center justify-between gap-3 border-t border-line pt-4">
        <div className="text-[11.5px] font-medium text-fg-muted">
          {t("settings.language")}
        </div>
        <div
          role="group"
          aria-label={t("settings.languageGroupAria")}
          className="inline-flex items-center rounded-md bg-surface-secondary p-0.5"
        >
          {LANGUAGE_OPTIONS.map((opt) => {
            const active = locale === opt.id;
            return (
              <button
                key={opt.id}
                type="button"
                aria-pressed={active}
                onClick={() => setLocale(opt.id)}
                className={cn(
                  "inline-flex h-6.5 min-w-[78px] items-center justify-center rounded-[5px] px-2.5 text-[12px] font-medium transition-colors duration-150 cursor-pointer whitespace-nowrap",
                  active
                    ? "bg-surface-elevated text-fg shadow-[var(--wlp-shadow-xs)]"
                    : "text-fg-muted hover:text-fg"
                )}
              >
                {opt.label}
              </button>
            );
          })}
        </div>
      </div>

      {/* Auto Archive */}
      <div className="space-y-2 border-t border-line pt-4">
        <div className="text-[11.5px] font-medium text-fg-muted">
          {t("settings.autoArchive")}
        </div>
        <form
          onSubmit={handleSaveSettings}
          className="flex items-center justify-between gap-3"
        >
          <div className="flex flex-wrap items-center gap-2 text-[13px] text-fg">
            <span>{t("settings.autoArchivePrefix")}</span>
            <Input
              type="number"
              min={0}
              value={autoArchiveDays}
              onChange={(e) => {
                const val = Number(e.target.value);
                setAutoArchiveDays(Number.isNaN(val) ? 0 : Math.max(0, val));
                setSettingsSaved(false);
              }}
              className="h-8 w-16 px-2 text-center font-mono"
            />
            <span>{t("settings.autoArchiveSuffix")}</span>
            {autoArchiveDays === 0 && (
              <span className="text-[12px] text-fg-muted">
                {t("settings.autoArchiveNever")}
              </span>
            )}
          </div>

          <Button
            type="submit"
            disabled={savingSettings}
            className="h-8 shrink-0"
          >
            {t("common.save")}
          </Button>
        </form>
        <div className="h-5 text-[12px] font-medium text-success">
          {settingsSaved ? t("common.saved") : ""}
        </div>
      </div>

      {/* Data Snapshot Export / Import */}
      <div className="space-y-3 border-t border-line pt-4">
        <div className="text-[11.5px] font-medium text-fg-muted">
          {t("settings.data")}
        </div>

        <div className="flex items-center gap-2">
          <Button
            type="button"
            variant="outline"
            disabled={exporting}
            onClick={() => void handleExport()}
            className="h-8"
          >
            <Download className="h-3.5 w-3.5 text-fg-muted" />
            <span>{t("settings.exportSnapshot")}</span>
          </Button>

          <Button
            type="button"
            variant="outline"
            disabled={importing}
            onClick={() => fileInputRef.current?.click()}
            className="h-8"
          >
            <Upload className="h-3.5 w-3.5 text-fg-muted" />
            <span>{t("settings.importSnapshot")}</span>
          </Button>

          <input
            ref={fileInputRef}
            type="file"
            accept="application/json,.json"
            onChange={(e) => void handleFileSelected(e)}
            className="hidden"
          />
        </div>

        {pendingImport && (
          <div className="space-y-2.5 rounded-md border border-line-strong bg-surface-secondary p-3">
            <div className="flex flex-wrap items-center justify-between gap-2 text-[12px]">
              <span className="truncate font-mono font-medium text-fg">
                {pendingImport.fileName}
              </span>
              <span className="font-mono text-fg-muted tabular-nums shrink-0">
                {t("settings.snapshotSummary", {
                  projects: pendingImport.projectCount,
                  tasks: pendingImport.taskCount,
                  notes: pendingImport.noteCount,
                })}
              </span>
            </div>

            <div className="flex items-center gap-2">
              <Button
                type="button"
                size="sm"
                disabled={importing}
                onClick={() => void handleExecuteImport("merge")}
              >
                {t("settings.importMerge")}
              </Button>
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={importing}
                onClick={() => void handleExecuteImport("replace")}
                className="text-danger hover:text-danger"
              >
                {t("settings.importReplace")}
              </Button>
              <Button
                type="button"
                size="sm"
                variant="ghost"
                disabled={importing}
                onClick={() => {
                  setPendingImport(null);
                  setImportError("");
                }}
              >
                {t("common.cancel")}
              </Button>
            </div>
          </div>
        )}

        <div className="h-5 text-[12px] font-medium">
          {importError ? (
            <span className="text-danger">{importError}</span>
          ) : importSuccess ? (
            <span className="text-success">{importSuccess}</span>
          ) : null}
        </div>
      </div>
    </div>
  );
}
