import { useEffect, useState } from "react";
import { Check, Code2, Copy, Terminal, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useConfirm } from "@/components/ui/confirm-dialog";
import { Input } from "@/components/ui/input";
import { useToast } from "@/components/ui/toast";
import { api, getErrorMessage, isUnauthorizedError } from "@/lib/api";
import { t as translateCurrent, useI18n } from "@/lib/i18n";
import type { ApiKeyItem } from "@/lib/types";

interface ApiKeysTabProps {
  open: boolean;
}

export function ApiKeysTab({ open }: ApiKeysTabProps) {
  const confirm = useConfirm();
  const toast = useToast();
  const { t, formatRelativeTime } = useI18n();

  const [keys, setKeys] = useState<ApiKeyItem[]>([]);
  const [loadingKeys, setLoadingKeys] = useState(false);
  const [keyName, setKeyName] = useState("");
  const [creatingKey, setCreatingKey] = useState(false);
  const [createdPlainKey, setCreatedPlainKey] = useState<string | null>(null);
  const [copiedKey, setCopiedKey] = useState(false);
  const [copiedMcp, setCopiedMcp] = useState(false);
  const [copiedCli, setCopiedCli] = useState(false);

  useEffect(() => {
    if (!open) return;
    setCreatedPlainKey(null);
    setCopiedKey(false);
    setCopiedMcp(false);
    setCopiedCli(false);

    let cancelled = false;
    setLoadingKeys(true);
    api
      .getApiKeys()
      .then((list) => {
        if (!cancelled) setKeys(list);
      })
      .catch((err) => {
        if (!cancelled && !isUnauthorizedError(err)) {
          toast.error(
            getErrorMessage(err, translateCurrent("settings.loadKeysError"))
          );
        }
      })
      .finally(() => {
        if (!cancelled) setLoadingKeys(false);
      });

    return () => {
      cancelled = true;
    };
  }, [open, toast]);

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
      setCopiedCli(false);
      setKeyName("");
    } catch (err) {
      if (!isUnauthorizedError(err)) {
        toast.error(getErrorMessage(err, t("settings.createKeyError")));
      }
    } finally {
      setCreatingKey(false);
    }
  }

  async function handleDeleteKey(item: ApiKeyItem) {
    const ok = await confirm({
      title: t("settings.revokeKeyTitle", { name: item.name }),
      detail: t("settings.revokeKeyDetail"),
      confirmText: t("settings.revokeConfirm"),
    });
    if (!ok) return;

    const prevKeys = keys;
    setKeys((prev) => prev.filter((k) => k.id !== item.id));
    try {
      await api.deleteApiKey(item.id);
    } catch (err) {
      setKeys(prevKeys);
      if (!isUnauthorizedError(err)) {
        toast.error(getErrorMessage(err, t("settings.revokeKeyError")));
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
      toast.error(t("settings.copyFailed"));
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
      toast.error(t("settings.copyFailed"));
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
      toast.error(t("settings.copyFailed"));
    }
  }

  return (
    <div className="space-y-3 pt-1">
      <form onSubmit={handleCreateKey} className="flex items-center gap-2">
        <Input
          value={keyName}
          onChange={(e) => setKeyName(e.target.value)}
          placeholder={t("settings.createKeyPlaceholder")}
          className="h-8 flex-1"
        />
        <Button
          type="submit"
          disabled={!keyName.trim() || creatingKey}
          className="h-8 shrink-0"
        >
          {t("settings.generate")}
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
              <span>
                {copiedKey ? t("settings.copied") : t("settings.copyKey")}
              </span>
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
              <span>
                {copiedMcp ? t("settings.copied") : t("settings.copyMcp")}
              </span>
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
              <span>
                {copiedCli ? t("settings.copied") : t("settings.copyCli")}
              </span>
            </Button>
          </div>
        </div>
      )}

      <div className="divide-y divide-line border-t border-line">
        {loadingKeys && keys.length === 0 ? (
          <div className="py-6 text-center text-xs text-fg-subtle">—</div>
        ) : keys.length === 0 ? (
          <div className="py-6 text-center text-xs text-fg-subtle">—</div>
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
                      : t("settings.keyNeverUsed")}
                  </span>
                </div>
              </div>

              <Button
                type="button"
                size="icon-sm"
                variant="ghost"
                onClick={() => void handleDeleteKey(item)}
                aria-label={t("settings.revokeKeyAria", { name: item.name })}
                className="text-fg-muted hover:text-danger shrink-0"
              >
                <Trash2 className="h-3.5 w-3.5" />
              </Button>
            </div>
          ))
        )}
      </div>
    </div>
  );
}
