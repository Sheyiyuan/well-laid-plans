import { useState } from "react";
import { BrandLogo } from "@/components/BrandLogo";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { api, ApiError } from "@/lib/api";
import { useI18n } from "@/lib/i18n";

interface AuthGateProps {
  setupRequired: boolean;
  onSuccess: () => void;
}

export function AuthGate({ setupRequired, onSuccess }: AuthGateProps) {
  const { t } = useI18n();
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [error, setError] = useState("");
  const [submitting, setSubmitting] = useState(false);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    const trimmedUser = username.trim();
    if (!trimmedUser || !password) return;

    if (setupRequired) {
      if (password.length < 6) {
        setError(t("auth.passwordTooShort"));
        return;
      }
      if (password !== confirmPassword) {
        setError(t("auth.passwordMismatch"));
        return;
      }
    }

    setError("");
    setSubmitting(true);
    try {
      if (setupRequired) {
        await api.setupAuth(trimmedUser, password);
      } else {
        await api.login(trimmedUser, password);
      }
      onSuccess();
    } catch (err) {
      if (err instanceof ApiError) {
        setError(err.message || t("auth.authFailed"));
      } else {
        setError(t("auth.authFailed"));
      }
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="flex min-h-dvh items-center justify-center bg-surface px-4 pt-safe pb-safe text-fg">
      <div className="w-full max-w-[320px] space-y-6">
        <div className="flex flex-col items-center gap-2 select-none">
          <BrandLogo className="h-8 w-8" />
          <h1 className="text-[16px] font-semibold tracking-tight text-fg">
            {t("brand.name")}
          </h1>
          {setupRequired && (
            <span className="text-[12px] font-medium text-fg-muted">
              {t("auth.setupSubtitle")}
            </span>
          )}
        </div>

        <form onSubmit={handleSubmit} className="space-y-3">
          <Input
            value={username}
            onChange={(e) => setUsername(e.target.value)}
            placeholder={t("auth.usernamePlaceholder")}
            autoComplete="username"
            autoFocus
            className="h-9"
          />

          <Input
            type="password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            placeholder={t("auth.passwordPlaceholder")}
            autoComplete={setupRequired ? "new-password" : "current-password"}
            className="h-9"
          />

          {setupRequired && (
            <Input
              type="password"
              value={confirmPassword}
              onChange={(e) => setConfirmPassword(e.target.value)}
              placeholder={t("auth.confirmPasswordPlaceholder")}
              autoComplete="new-password"
              className="h-9"
            />
          )}

          <div className="h-5 truncate text-[12px] font-medium text-danger">
            {error}
          </div>

          <Button
            type="submit"
            disabled={
              !username.trim() ||
              !password ||
              (setupRequired && !confirmPassword) ||
              submitting
            }
            className="h-9 w-full text-[13px] font-medium"
          >
            {setupRequired ? t("auth.setupSubmit") : t("auth.loginSubmit")}
          </Button>
        </form>
      </div>
    </div>
  );
}
