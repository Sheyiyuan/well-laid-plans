import { useEffect, useRef, useState } from "react";
import { Check, Code2, Copy, Download, Terminal, Trash2, Upload } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useConfirm } from "@/components/ui/confirm-dialog";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { useToast } from "@/components/ui/toast";
import { api, getErrorMessage, isUnauthorizedError } from "@/lib/api";
import { formatRelativeTime } from "@/lib/constants";
import { THEMES, useTheme } from "@/lib/theme";
import type { ApiKeyItem } from "@/lib/types";
import { cn } from "@/lib/utils";

interface SettingsDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  username?: string;
  authDisabled?: boolean;
  onDataChanged: () => void;
}

interface PendingImport {
  fileName: string;
  data: Record<string, unknown>;
  projectCount: number;
  taskCount: number;
  noteCount: number;
}

export function SettingsDialog({
  open,
  onOpenChange,
  username,
  authDisabled,
  onDataChanged,
}: SettingsDialogProps) {
  const confirm = useConfirm();
  const toast = useToast();
  const [theme, setTheme] = useTheme();
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [tab, setTab] = useState<"general" | "keys" | "password">("general");

  // General settings state
  const [autoArchiveDays, setAutoArchiveDays] = useState(0);
  const [savingSettings, setSavingSettings] = useState(false);
  const [settingsSaved, setSettingsSaved] = useState(false);

  // Import / Export state
  const [exporting, setExporting] = useState(false);
  const [pendingImport, setPendingImport] = useState<PendingImport | null>(null);
  const [importing, setImporting] = useState(false);
  const [importError, setImportError] = useState("");
  const [importSuccess, setImportSuccess] = useState("");

  // API Keys state
  const [keys, setKeys] = useState<ApiKeyItem[]>([]);
  const [loadingKeys, setLoadingKeys] = useState(false);
  const [keyName, setKeyName] = useState("");
  const [creatingKey, setCreatingKey] = useState(false);
  const [createdPlainKey, setCreatedPlainKey] = useState<string | null>(null);
  const [copiedKey, setCopiedKey] = useState(false);
  const [copiedMcp, setCopiedMcp] = useState(false);
  const [copiedCli, setCopiedCli] = useState(false);

  // Password state
  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [pwdSaving, setPwdSaving] = useState(false);
  const [pwdError, setPwdError] = useState("");
  const [pwdSuccess, setPwdSuccess] = useState(false);

  useEffect(() => {
    if (!open) return;
    setTab("general");
    setSettingsSaved(false);
    setPendingImport(null);
    setImportError("");
    setImportSuccess("");
    setCreatedPlainKey(null);
    setCopiedKey(false);
    setCopiedMcp(false);
    setCopiedCli(false);
    setPwdError("");
    setPwdSuccess(false);
    setCurrentPassword("");
    setNewPassword("");
    setConfirmPassword("");

    let cancelled = false;

    api
      .getSettings()
      .then((s) => {
        if (!cancelled) setAutoArchiveDays(s.autoArchiveDays ?? 0);
      })
      .catch((err) => {
        if (!cancelled && !isUnauthorizedError(err)) {
          toast.error(getErrorMessage(err, "加载设置失败"));
        }
      });

    setLoadingKeys(true);
    api
      .getApiKeys()
      .then((list) => {
        if (!cancelled) setKeys(list);
      })
      .catch((err) => {
        if (!cancelled && !isUnauthorizedError(err)) {
          toast.error(getErrorMessage(err, "加载 API Keys 失败"));
        }
      })
      .finally(() => {
        if (!cancelled) setLoadingKeys(false);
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
        toast.error(getErrorMessage(err, "保存设置失败"));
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
        toast.error(getErrorMessage(err, "导出快照失败"));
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
        setImportError("文件格式不正确");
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
      setImportError("文件格式不正确");
    }
  }

  async function handleExecuteImport(mode: "merge" | "replace") {
    if (!pendingImport || importing) return;

    if (mode === "replace") {
      const ok = await confirm({
        title: "覆盖导入",
        detail:
          "将清空当前全部项目与需求，并替换为快照内容；导入前会自动下载一份当前数据备份",
        confirmText: "覆盖",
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
        `已导入 项目 ${res.counts.projects} · 需求 ${res.counts.tasks}`
      );
      api
        .getSettings()
        .then((s) => setAutoArchiveDays(s.autoArchiveDays ?? 0))
        .catch((err) => {
          if (!isUnauthorizedError(err)) {
            toast.error(getErrorMessage(err, "刷新设置失败"));
          }
        });
      onDataChanged();
    } catch (err) {
      if (!isUnauthorizedError(err)) {
        setImportError(getErrorMessage(err, "导入失败"));
      }
    } finally {
      setImporting(false);
    }
  }

  async function handleCreateKey(e: React.FormEvent) {
    e.preventDefault();
    const trimmed = keyName.trim();
    if (!trimmed || creatingKey) return;
    setCreatingKey(true);
    try {
      const res = await api.createApiKey(trimmed);
      setKeys((prev) => [res.item, ...prev]);
      setCreatedPlainKey(res.key);
      setCopiedKey(false);
      setCopiedMcp(false);
      setKeyName("");
    } catch (err) {
      if (!isUnauthorizedError(err)) {
        toast.error(getErrorMessage(err, "生成 API Key 失败"));
      }
    } finally {
      setCreatingKey(false);
    }
  }

  async function handleDeleteKey(item: ApiKeyItem) {
    const ok = await confirm({
      title: `吊销 API Key「${item.name}」`,
      detail: "使用该 Key 的客户端将立即失效",
      confirmText: "吊销",
    });
    if (!ok) return;

    const prevKeys = keys;
    setKeys((prev) => prev.filter((k) => k.id !== item.id));
    try {
      await api.deleteApiKey(item.id);
    } catch (err) {
      setKeys(prevKeys);
      if (!isUnauthorizedError(err)) {
        toast.error(getErrorMessage(err, "吊销 API Key 失败"));
      }
    }
  }

  async function handleCopyPlainKey() {
    if (!createdPlainKey) return;
    try {
      await navigator.clipboard.writeText(createdPlainKey);
      setCopiedKey(true);
      window.setTimeout(() => setCopiedKey(false), 1800);
    } catch {
      toast.error("复制失败，请手动复制");
    }
  }

  async function handleCopyMcpConfig() {
    if (!createdPlainKey) return;
    const mcpConfig = JSON.stringify(
      {
        mcpServers: {
          "well-laid-plans": {
            url: `${window.location.origin}/mcp`,
            headers: {
              Authorization: `Bearer ${createdPlainKey}`,
            },
          },
        },
      },
      null,
      2
    );
    try {
      await navigator.clipboard.writeText(mcpConfig);
      setCopiedMcp(true);
      window.setTimeout(() => setCopiedMcp(false), 1800);
    } catch {
      toast.error("复制失败，请手动复制");
    }
  }

  async function handleCopyCliCommand() {
    if (!createdPlainKey) return;
    const cmd = `wlp login add --url ${window.location.origin} --key ${createdPlainKey}`;
    try {
      await navigator.clipboard.writeText(cmd);
      setCopiedCli(true);
      window.setTimeout(() => setCopiedCli(false), 1800);
    } catch {
      toast.error("复制失败，请手动复制");
    }
  }

  async function handleChangePassword(e: React.FormEvent) {
    e.preventDefault();
    setPwdError("");
    setPwdSuccess(false);

    if (newPassword.length < 6) {
      setPwdError("新密码至少 6 位");
      return;
    }
    if (newPassword !== confirmPassword) {
      setPwdError("两次新密码不一致");
      return;
    }

    setPwdSaving(true);
    try {
      await api.changePassword(currentPassword, newPassword);
      setCurrentPassword("");
      setNewPassword("");
      setConfirmPassword("");
      setPwdSuccess(true);
    } catch (err) {
      if (isUnauthorizedError(err)) {
        setPwdError("会话已过期，请重新登录");
      } else {
        setPwdError(getErrorMessage(err, "更新失败"));
      }
    } finally {
      setPwdSaving(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="flex h-[min(560px,calc(100vh-4rem))] w-[calc(100%-2rem)] max-w-[520px] flex-col gap-0 overflow-hidden p-0">
        <DialogHeader className="shrink-0 px-5 pt-5 pb-3 pr-12">
          <DialogTitle className="flex items-center gap-2">
            <span>设置</span>
            {username && (
              <span className="font-mono text-[12px] font-normal text-fg-muted">
                {username}
              </span>
            )}
          </DialogTitle>
        </DialogHeader>

        <Tabs
          value={tab}
          onValueChange={(v) => setTab(v as "general" | "keys" | "password")}
          className="flex min-h-0 flex-1 flex-col"
        >
          <div className="shrink-0 px-5 pb-3">
            <TabsList className="w-full">
              <TabsTrigger value="general" className="flex-1">
                通用
              </TabsTrigger>
              <TabsTrigger value="keys" className="flex-1">
                API Keys
              </TabsTrigger>
              {!authDisabled && (
                <TabsTrigger value="password" className="flex-1">
                  密码
                </TabsTrigger>
              )}
            </TabsList>
          </div>

          <div className="min-h-0 flex-1 overflow-y-auto no-scrollbar px-5 pb-5">
            {/* General Tab */}
            <TabsContent value="general" className="space-y-5 pt-1">
              {/* Theme Appearance */}
              <div className="space-y-2.5">
                <div className="text-[11.5px] font-medium text-fg-muted">
                  外观
                </div>
                <div
                  role="group"
                  aria-label="外观主题"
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
                            {/* Mini axes */}
                            <span
                              className="absolute inset-y-1 left-1/2 w-px -translate-x-1/2"
                              style={{ backgroundColor: p.border }}
                            />
                            <span
                              className="absolute inset-x-1 top-1/2 h-px -translate-y-1/2"
                              style={{ backgroundColor: p.border }}
                            />
                            {/* Mini accent CTA pill */}
                            <span
                              className="absolute right-1.5 top-1.5 h-1.5 w-3.5 rounded-full"
                              style={{ backgroundColor: p.accent }}
                            />
                            {/* 4 tiny task-type dots */}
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

                        {/* Label + Accent & Active Indicator (zero width/weight jitter) */}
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

              {/* Auto Archive */}
              <div className="space-y-2 border-t border-line pt-4">
                <div className="text-[11.5px] font-medium text-fg-muted">
                  自动归档
                </div>
                <form
                  onSubmit={handleSaveSettings}
                  className="flex items-center justify-between gap-3"
                >
                  <div className="flex flex-wrap items-center gap-2 text-[13px] text-fg">
                    <span>已完成超过</span>
                    <Input
                      type="number"
                      min={0}
                      value={autoArchiveDays}
                      onChange={(e) => {
                        const val = Number(e.target.value);
                        setAutoArchiveDays(
                          Number.isNaN(val) ? 0 : Math.max(0, val)
                        );
                        setSettingsSaved(false);
                      }}
                      className="h-8 w-16 px-2 text-center font-mono"
                    />
                    <span>天后自动归档</span>
                    {autoArchiveDays === 0 && (
                      <span className="text-[12px] text-fg-muted">永不</span>
                    )}
                  </div>

                  <Button
                    type="submit"
                    disabled={savingSettings}
                    className="h-8 shrink-0"
                  >
                    保存
                  </Button>
                </form>
                <div className="h-5 text-[12px] font-medium text-success">
                  {settingsSaved ? "已保存" : ""}
                </div>
              </div>

              {/* Data Snapshot Export / Import */}
              <div className="space-y-3 border-t border-line pt-4">
                <div className="text-[11.5px] font-medium text-fg-muted">
                  数据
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
                    <span>导出快照</span>
                  </Button>

                  <Button
                    type="button"
                    variant="outline"
                    disabled={importing}
                    onClick={() => fileInputRef.current?.click()}
                    className="h-8"
                  >
                    <Upload className="h-3.5 w-3.5 text-fg-muted" />
                    <span>导入快照</span>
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
                        项目 {pendingImport.projectCount} · 需求{" "}
                        {pendingImport.taskCount} · 进展{" "}
                        {pendingImport.noteCount}
                      </span>
                    </div>

                    <div className="flex items-center gap-2">
                      <Button
                        type="button"
                        size="sm"
                        disabled={importing}
                        onClick={() => void handleExecuteImport("merge")}
                      >
                        合并导入
                      </Button>
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        disabled={importing}
                        onClick={() => void handleExecuteImport("replace")}
                        className="text-danger hover:text-danger"
                      >
                        覆盖导入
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
                        取消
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
            </TabsContent>

            {/* API Keys Tab */}
            <TabsContent value="keys" className="space-y-3 pt-1">
              <form
                onSubmit={handleCreateKey}
                className="flex items-center gap-2"
              >
                <Input
                  value={keyName}
                  onChange={(e) => setKeyName(e.target.value)}
                  placeholder="如 Cursor MCP / 巡检脚本"
                  className="h-8 flex-1"
                />
                <Button
                  type="submit"
                  disabled={!keyName.trim() || creatingKey}
                  className="h-8 shrink-0"
                >
                  生成
                </Button>
              </form>

              {createdPlainKey && (
                <div className="space-y-2 rounded-md border border-line-strong bg-surface-secondary p-3">
                  <div className="break-all font-mono text-[12px] text-fg select-all">
                    {createdPlainKey}
                  </div>
                  <div className="flex flex-wrap items-center gap-1.5">
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      onClick={() => void handleCopyPlainKey()}
                      className="h-7 text-[11.5px]"
                    >
                      {copiedKey ? (
                        <Check className="h-3 w-3 text-success" />
                      ) : (
                        <Copy className="h-3 w-3 text-fg-muted" />
                      )}
                      <span>{copiedKey ? "已复制" : "复制 Key"}</span>
                    </Button>

                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      onClick={() => void handleCopyMcpConfig()}
                      className="h-7 text-[11.5px]"
                    >
                      {copiedMcp ? (
                        <Check className="h-3 w-3 text-success" />
                      ) : (
                        <Code2 className="h-3 w-3 text-fg-muted" />
                      )}
                      <span>{copiedMcp ? "已复制" : "复制 MCP JSON"}</span>
                    </Button>

                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      onClick={() => void handleCopyCliCommand()}
                      className="h-7 text-[11.5px]"
                    >
                      {copiedCli ? (
                        <Check className="h-3 w-3 text-success" />
                      ) : (
                        <Terminal className="h-3 w-3 text-fg-muted" />
                      )}
                      <span>{copiedCli ? "已复制" : "复制 CLI 命令"}</span>
                    </Button>
                  </div>
                </div>
              )}

              <div className="divide-y divide-line border-t border-line">
                {loadingKeys && keys.length === 0 ? (
                  <div className="py-6 text-center text-xs text-fg-subtle">
                    —
                  </div>
                ) : keys.length === 0 ? (
                  <div className="py-6 text-center text-xs text-fg-subtle">
                    —
                  </div>
                ) : (
                  keys.map((item) => (
                    <div
                      key={item.id}
                      className="flex items-center justify-between gap-3 py-2.5"
                    >
                      <div className="min-w-0 flex-1">
                        <div className="truncate text-[13px] font-medium text-fg">
                          {item.name}
                        </div>
                        <div className="mt-0.5 flex items-center gap-2 font-mono text-[11px] text-fg-muted">
                          <span>{item.keyPrefix}...</span>
                          <span>·</span>
                          <span>
                            {item.lastUsedAt
                              ? formatRelativeTime(item.lastUsedAt)
                              : "未使用"}
                          </span>
                        </div>
                      </div>

                      <Button
                        type="button"
                        size="icon-sm"
                        variant="ghost"
                        onClick={() => void handleDeleteKey(item)}
                        aria-label={`吊销 ${item.name}`}
                        className="text-fg-muted hover:text-danger shrink-0"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </Button>
                    </div>
                  ))
                )}
              </div>
            </TabsContent>

            {/* Password Tab */}
            {!authDisabled && (
              <TabsContent value="password" className="pt-1">
                <form onSubmit={handleChangePassword} className="space-y-3">
                  <Input
                    type="password"
                    value={currentPassword}
                    onChange={(e) => setCurrentPassword(e.target.value)}
                    placeholder="当前密码"
                    autoComplete="current-password"
                  />
                  <Input
                    type="password"
                    value={newPassword}
                    onChange={(e) => setNewPassword(e.target.value)}
                    placeholder="新密码（至少 6 位）"
                    autoComplete="new-password"
                  />
                  <Input
                    type="password"
                    value={confirmPassword}
                    onChange={(e) => setConfirmPassword(e.target.value)}
                    placeholder="确认新密码"
                    autoComplete="new-password"
                  />

                  <div className="h-5 text-[12px] font-medium">
                    {pwdError ? (
                      <span className="text-danger">{pwdError}</span>
                    ) : pwdSuccess ? (
                      <span className="text-success">密码已更新</span>
                    ) : null}
                  </div>

                  <div className="flex justify-end">
                    <Button
                      type="submit"
                      disabled={
                        !currentPassword ||
                        !newPassword ||
                        !confirmPassword ||
                        pwdSaving
                      }
                    >
                      更新密码
                    </Button>
                  </div>
                </form>
              </TabsContent>
            )}
          </div>
        </Tabs>
      </DialogContent>
    </Dialog>
  );
}
