import { useEffect, useState } from "react";
import { Info } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { api, getErrorMessage, isUnauthorizedError } from "@/lib/api";
import { formatFileSize, useI18n } from "@/lib/i18n";
import type { SanitizedStorageConfig, StorageDriverMode } from "@/lib/types";
import { cn } from "@/lib/utils";

function storageDraft(config?: SanitizedStorageConfig) {
  const { s3, webdav } = config ?? {};
  return {
    driver: config?.driver ?? "auto",
    s3: {
      endpoint: s3?.endpoint ?? "",
      region: s3?.region || "auto",
      bucket: s3?.bucket ?? "",
      accessKeyId: s3?.accessKeyId ?? "",
      secretAccessKey: "",
      prefix: s3?.prefix ?? "",
      forcePathStyle: s3?.forcePathStyle ?? true,
    },
    webdav: {
      url: webdav?.url ?? "",
      username: webdav?.username ?? "",
      password: "",
      basePath: webdav?.basePath ?? "",
    },
  };
}

function validStorageUrl(value: string) {
  try {
    const url = new URL(value);
    return (
      /^https?:\/\//i.test(value.trim()) &&
      !url.username && !url.password && !url.search && !url.hash
    );
  } catch {
    return false;
  }
}

function Field({
  label,
  wide,
  ...props
}: React.ComponentProps<"input"> & { label: string; wide?: boolean }) {
  return (
    <label className={cn("min-w-0 space-y-1", wide && "col-span-full")}>
      <span className="block text-[11.5px] font-medium text-fg-muted">{label}</span>
      <Input autoComplete="off" spellCheck={false} {...props} />
    </label>
  );
}

export function StorageTab({ open }: { open: boolean }) {
  const { t, locale } = useI18n();
  const [config, setConfig] = useState<SanitizedStorageConfig | null>(null);
  const [draft, setDraft] = useState(() => storageDraft());
  const [busy, setBusy] = useState<"save" | "test" | null>(null);
  const [feedback, setFeedback] = useState<{ ok: boolean; message: string }>();

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    api.getStorageConfig()
      .then((value) => {
        if (cancelled) return;
        setConfig(value);
        setDraft(storageDraft(value));
      })
      .catch((err) => {
        if (cancelled || isUnauthorizedError(err)) return;
        setFeedback({
          ok: false,
          message: getErrorMessage(err, t("settings.loadSettingsError")),
        });
      });
    return () => {
      cancelled = true;
    };
  }, [open, t]);

  if (!config) {
    return (
      <p
        role="status"
        className={cn("h-5 truncate text-xs text-fg-muted", feedback && "text-danger")}
      >
        {feedback?.message ?? t("storage.loading")}
      </p>
    );
  }

  const { driver, s3, webdav } = draft;
  const { managedByEnv, availableBuiltins, effectiveDriver, maxBytes } = config;
  const hasSecret = config.s3?.hasSecretAccessKey;
  const drivers: StorageDriverMode[] = [
    "auto",
    ...availableBuiltins.filter((item) => item === "r2" || item === "local"),
    "s3",
    "webdav",
  ];
  const disabled = managedByEnv || !!busy;

  function update(fields: Partial<typeof draft>) {
    setDraft({ ...draft, ...fields });
    setFeedback(undefined);
  }

  function s3Input(key: Exclude<keyof typeof s3, "forcePathStyle">) {
    return {
      label: t(`storage.${key}`),
      value: s3[key],
      onChange: (e: React.ChangeEvent<HTMLInputElement>) =>
        update({ s3: { ...s3, [key]: e.target.value } }),
    };
  }

  function webdavInput(key: keyof typeof webdav) {
    return {
      label: t(key === "url" ? "storage.webdavUrl" : `storage.${key}`),
      value: webdav[key],
      onChange: (e: React.ChangeEvent<HTMLInputElement>) =>
        update({ webdav: { ...webdav, [key]: e.target.value } }),
    };
  }

  async function run(action: "test" | "save") {
    if (busy || (managedByEnv && action === "save")) return;
    const url = driver === "s3" ? s3.endpoint : driver === "webdav" ? webdav.url : null;
    if (!managedByEnv && url !== null && !validStorageUrl(url)) {
      setFeedback({ ok: false, message: t("storage.invalidUrl") });
      return;
    }
    if (
      !managedByEnv && driver === "s3" &&
      (!s3.region.trim() || !s3.bucket.trim() || !s3.accessKeyId.trim() ||
        (!hasSecret && !s3.secretAccessKey))
    ) {
      setFeedback({ ok: false, message: t("storage.missingS3") });
      return;
    }
    setBusy(action);
    setFeedback(undefined);
    try {
      if (action === "test") {
        const result = await api.testStorageConnection(managedByEnv ? undefined : draft);
        const status = result.ok
          ? t("storage.testSuccess")
          : t(result.driver ? "storage.testError" : "storage.inactive");
        setFeedback({
          ok: result.ok,
          message: locale === "en" && result.message ? result.message : status,
        });
      } else {
        const saved = await api.updateStorageConfig(draft);
        setConfig(saved);
        setDraft(storageDraft(saved));
        setFeedback({ ok: true, message: t("common.saved") });
      }
    } catch (err) {
      setFeedback({
        ok: false,
        message: isUnauthorizedError(err)
          ? t("settings.sessionExpired")
          : getErrorMessage(
              err,
              t(action === "test" ? "storage.testError" : "settings.saveSettingsError")
            ),
      });
    } finally {
      setBusy(null);
    }
  }

  return (
    <form
      noValidate
      onSubmit={(e) => {
        e.preventDefault();
        void run("save");
      }}
      className="flex h-full min-h-0 flex-col"
    >
      <div className="no-scrollbar min-h-0 flex-1 space-y-3 overflow-y-auto pt-1 pb-3">
        <div className="flex items-center justify-between gap-2 border-b border-line pb-3 text-xs text-fg-muted">
          <div className="flex items-center gap-2">
            <span>{t("storage.active")}</span>
            <span className="rounded-md bg-surface-secondary px-2 py-1 font-medium text-fg">
              {effectiveDriver && config.enabled
                ? t(`storage.${effectiveDriver}`)
                : t("storage.inactive")}
            </span>
          </div>
          <span className="tabular-nums">
            {t("storage.limit", { size: formatFileSize(maxBytes, locale) })}
          </span>
        </div>
        {managedByEnv && (
          <p className="flex gap-2 text-xs leading-relaxed text-fg-muted">
            <Info className="mt-0.5 h-3.5 w-3.5 shrink-0" />
            {t("storage.managed")}
          </p>
        )}
        <div className="flex items-center justify-between gap-2">
          <span className="text-xs font-medium text-fg">{t("storage.driver")}</span>
          <Select
            value={driver}
            disabled={disabled}
            onValueChange={(value) => update({ driver: value as StorageDriverMode })}
          >
            <SelectTrigger aria-label={t("storage.driver")} className="w-1/2">
              <SelectValue>{t(`storage.${driver}`)}</SelectValue>
            </SelectTrigger>
            <SelectContent>
              {drivers.map((value) => (
                <SelectItem key={value} value={value}>{t(`storage.${value}`)}</SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        {driver === "s3" && (
          <fieldset disabled={disabled} className="grid min-w-0 grid-cols-2 gap-2.5">
            <Field {...s3Input("endpoint")} type="url" wide />
            <Field {...s3Input("region")} />
            <Field {...s3Input("bucket")} />
            <Field {...s3Input("accessKeyId")} />
            <Field {...s3Input("prefix")} />
            <Field
              {...s3Input("secretAccessKey")}
              wide
              type="password"
              autoComplete="new-password"
              placeholder={hasSecret ? t("storage.savedSecret") : undefined}
            />
            <label className="col-span-full flex items-center gap-2 text-xs text-fg-secondary">
              <input
                type="checkbox"
                checked={s3.forcePathStyle}
                className="h-3.5 w-3.5 accent-primary"
                onChange={(e) => update({ s3: { ...s3, forcePathStyle: e.target.checked } })}
              />
              {t("storage.forcePathStyle")}
            </label>
          </fieldset>
        )}
        {driver === "webdav" && (
          <fieldset disabled={disabled} className="grid min-w-0 grid-cols-2 gap-2.5">
            <Field {...webdavInput("url")} type="url" wide />
            <Field {...webdavInput("username")} />
            <Field {...webdavInput("basePath")} />
            <Field
              {...webdavInput("password")}
              wide
              type="password"
              autoComplete="new-password"
              placeholder={config.webdav?.hasPassword ? t("storage.savedSecret") : undefined}
            />
          </fieldset>
        )}
      </div>
      <div className="shrink-0 space-y-1.5 border-t border-line pt-1.5">
        <div
          role="status"
          title={feedback?.message}
          className={cn(
            "h-5 overflow-x-auto whitespace-nowrap text-xs leading-5 text-fg-muted no-scrollbar",
            feedback && (feedback.ok ? "text-success" : "text-danger")
          )}
        >
          {busy
            ? t(busy === "test" ? "storage.testing" : "storage.saving")
            : feedback?.message}
        </div>
        <div className="flex justify-end gap-2">
          <Button
            type="button"
            variant="outline"
            disabled={!!busy}
            onClick={() => void run("test")}
          >
            {t("storage.test")}
          </Button>
          <Button type="submit" disabled={disabled}>{t("common.save")}</Button>
        </div>
      </div>
    </form>
  );
}
