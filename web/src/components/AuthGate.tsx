import { useState } from "react";
import { BrandLogo } from "@/components/BrandLogo";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { api, ApiError } from "@/lib/api";

interface AuthGateProps {
  setupRequired: boolean;
  onSuccess: () => void;
}

export function AuthGate({ setupRequired, onSuccess }: AuthGateProps) {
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
        setError("密码至少 6 位");
        return;
      }
      if (password !== confirmPassword) {
        setError("两次密码不一致");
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
        setError(err.message || "认证失败");
      } else {
        setError("认证失败");
      }
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="flex min-h-screen items-center justify-center bg-white px-4 text-[#111111]">
      <div className="w-full max-w-[320px] space-y-6">
        <div className="flex flex-col items-center gap-2 select-none">
          <BrandLogo className="h-8 w-8" />
          <h1 className="text-[16px] font-semibold tracking-tight text-neutral-950">
            计划妥当
          </h1>
          {setupRequired && (
            <span className="text-[12px] font-medium text-neutral-400">
              初始化管理员账号
            </span>
          )}
        </div>

        <form onSubmit={handleSubmit} className="space-y-3">
          <Input
            value={username}
            onChange={(e) => setUsername(e.target.value)}
            placeholder="用户名"
            autoComplete="username"
            autoFocus
            className="h-9"
          />

          <Input
            type="password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            placeholder="密码"
            autoComplete={setupRequired ? "new-password" : "current-password"}
            className="h-9"
          />

          {setupRequired && (
            <Input
              type="password"
              value={confirmPassword}
              onChange={(e) => setConfirmPassword(e.target.value)}
              placeholder="确认密码"
              autoComplete="new-password"
              className="h-9"
            />
          )}

          {error && (
            <div className="text-[12px] font-medium text-rose-600">{error}</div>
          )}

          <Button
            type="submit"
            disabled={
              !username.trim() ||
              !password ||
              (setupRequired && !confirmPassword) ||
              submitting
            }
            className="h-9 w-full bg-neutral-900 text-[13px] font-medium text-white hover:bg-neutral-800"
          >
            {setupRequired ? "创建并进入" : "登录"}
          </Button>
        </form>
      </div>
    </div>
  );
}
