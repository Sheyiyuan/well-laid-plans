import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { api, getErrorMessage, isUnauthorizedError } from "@/lib/api";
import { useI18n } from "@/lib/i18n";

interface PasswordTabProps {
  open: boolean;
}

export function PasswordTab({ open }: PasswordTabProps) {
  const { t } = useI18n();
  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [pwdSaving, setPwdSaving] = useState(false);
  const [pwdError, setPwdError] = useState("");
  const [pwdSuccess, setPwdSuccess] = useState(false);

  useEffect(() => {
    if (!open) return;
    setPwdError("");
    setPwdSuccess(false);
    setCurrentPassword("");
    setNewPassword("");
    setConfirmPassword("");
  }, [open]);

  async function handleChangePassword(e: React.FormEvent) {
    e.preventDefault();
    setPwdError("");
    setPwdSuccess(false);

    if (newPassword.length < 6) {
      setPwdError(t("settings.passwordTooShort"));
      return;
    }
    if (newPassword !== confirmPassword) {
      setPwdError(t("settings.passwordMismatch"));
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
        setPwdError(t("settings.sessionExpired"));
      } else {
        setPwdError(getErrorMessage(err, t("settings.passwordUpdateError")));
      }
    } finally {
      setPwdSaving(false);
    }
  }

  return (
    <form onSubmit={handleChangePassword} className="space-y-3 pt-1">
      <Input
        type="password"
        value={currentPassword}
        onChange={(e) => setCurrentPassword(e.target.value)}
        placeholder={t("settings.currentPasswordPlaceholder")}
        autoComplete="current-password"
      />
      <Input
        type="password"
        value={newPassword}
        onChange={(e) => setNewPassword(e.target.value)}
        placeholder={t("settings.newPasswordPlaceholder")}
        autoComplete="new-password"
      />
      <Input
        type="password"
        value={confirmPassword}
        onChange={(e) => setConfirmPassword(e.target.value)}
        placeholder={t("settings.confirmNewPasswordPlaceholder")}
        autoComplete="new-password"
      />

      <div className="h-5 text-[12px] font-medium">
        {pwdError ? (
          <span className="text-danger">{pwdError}</span>
        ) : pwdSuccess ? (
          <span className="text-success">{t("settings.passwordUpdated")}</span>
        ) : null}
      </div>

      <div className="flex justify-end">
        <Button
          type="submit"
          disabled={
            !currentPassword || !newPassword || !confirmPassword || pwdSaving
          }
        >
          {t("settings.updatePassword")}
        </Button>
      </div>
    </form>
  );
}
