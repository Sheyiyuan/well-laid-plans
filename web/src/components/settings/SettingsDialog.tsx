import { useEffect, useState } from "react";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { useI18n } from "@/lib/i18n";
import { ApiKeysTab } from "./ApiKeysTab";
import { GeneralTab } from "./GeneralTab";
import { PasswordTab } from "./PasswordTab";
import { StorageTab } from "./StorageTab";

type SettingsTab = "general" | "keys" | "password" | "storage";

interface SettingsDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  username?: string;
  authDisabled?: boolean;
  onDataChanged: () => void;
}

export function SettingsDialog({
  open,
  onOpenChange,
  username,
  authDisabled,
  onDataChanged,
}: SettingsDialogProps) {
  const { t } = useI18n();
  const [tab, setTab] = useState<SettingsTab>("general");

  useEffect(() => {
    if (open) {
      setTab("general");
    }
  }, [open]);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="flex h-[min(580px,calc(100vh-4rem))] w-[calc(100%-2rem)] max-w-[520px] flex-col gap-0 overflow-hidden p-0">
        <DialogHeader className="shrink-0 px-5 pt-5 pb-3 pr-12">
          <DialogTitle className="flex items-center gap-2">
            <span>{t("settings.title")}</span>
            {username && (
              <span className="font-mono text-[12px] font-normal text-fg-muted">
                {username}
              </span>
            )}
          </DialogTitle>
          <DialogDescription className="sr-only">
            {t("settings.title")}
          </DialogDescription>
        </DialogHeader>

        <Tabs
          value={tab}
          onValueChange={(v) => setTab(v as SettingsTab)}
          className="flex min-h-0 flex-1 flex-col"
        >
          <div className="shrink-0 px-3 pb-3 sm:px-5">
            <TabsList className="w-full max-sm:[&>button]:px-1">
              <TabsTrigger value="general" className="flex-1">
                {t("settings.tabGeneral")}
              </TabsTrigger>
              <TabsTrigger value="keys" className="flex-1">
                {t("settings.tabKeys")}
              </TabsTrigger>
              {!authDisabled && (
                <TabsTrigger value="password" className="flex-1">
                  {t("settings.tabPassword")}
                </TabsTrigger>
              )}
              <TabsTrigger value="storage" className="flex-1">
                {t("settings.tabStorage")}
              </TabsTrigger>
            </TabsList>
          </div>

          <div className="min-h-0 flex-1 overflow-y-auto no-scrollbar px-5 pb-5">
            <TabsContent value="general">
              <GeneralTab open={open} onDataChanged={onDataChanged} />
            </TabsContent>

            <TabsContent value="keys">
              <ApiKeysTab open={open} />
            </TabsContent>

            {!authDisabled && (
              <TabsContent value="password">
                <PasswordTab open={open} />
              </TabsContent>
            )}

            <TabsContent value="storage" className="h-full">
              <StorageTab open={open} />
            </TabsContent>
          </div>
        </Tabs>
      </DialogContent>
    </Dialog>
  );
}
