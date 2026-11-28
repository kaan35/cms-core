"use client";

import {
  api,
  Button,
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
  InputField,
  InputSwitchField,
  Skeleton,
  toast,
  useApi,
  useSaveShortcut,
} from "@cms/admin-shell";
import { AlertCircle, Keyboard, RefreshCw, RotateCcw, Save, Shield } from "lucide-react";
import * as React from "react";
import { VAULT_SETTINGS_CHANNEL_NAME } from "../crypto/vaultRuntime";
import {
  DEFAULT_VAULT_SHORTCUTS,
  formatShortcutFromEvent,
  type VaultShortcuts,
} from "../crypto/vaultShortcuts";
import { VaultChangeMasterPasswordCard } from "./VaultChangeMasterPasswordCard";
import { updateVaultSessionSettings } from "./vaultSessionStore";

interface VaultSettingsData {
  autoLockMinutes: number;
  clipboardClearSeconds: number;
  lockOnTabHide: boolean;
  lockOnRouteLeave: boolean;
  lockOnWindowBlur: boolean;
  lockOnRefresh: boolean;
  shortcuts: VaultShortcuts;
}

interface VaultSettingsResponse {
  settings: Omit<
    VaultSettingsData,
    "shortcuts" | "lockOnRouteLeave" | "lockOnWindowBlur" | "lockOnRefresh"
  > & {
    lockOnRouteLeave?: boolean;
    lockOnWindowBlur?: boolean;
    lockOnRefresh?: boolean;
    shortcuts?: Partial<VaultShortcuts>;
  };
}

const DEFAULT_SETTINGS: VaultSettingsData = {
  autoLockMinutes: 5,
  clipboardClearSeconds: 30,
  lockOnTabHide: true,
  lockOnRouteLeave: false,
  lockOnWindowBlur: false,
  lockOnRefresh: true,
  shortcuts: DEFAULT_VAULT_SHORTCUTS,
};

const SHORTCUT_FIELDS: ReadonlyArray<{ key: keyof VaultShortcuts; label: string }> = [
  { key: "lock", label: "Lock Vault" },
  { key: "copyUsername", label: "Copy Username" },
  { key: "copyPassword", label: "Copy Password" },
  { key: "copyTotp", label: "Copy TOTP Code" },
  { key: "focusSearch", label: "Focus Search" },
];

export function VaultSettingsTab() {
  const { data, isLoading, error, mutate } = useApi<VaultSettingsResponse>("/vault/settings");
  const [formState, setFormState] = React.useState<VaultSettingsData>(DEFAULT_SETTINGS);
  const [isSubmitting, setIsSubmitting] = React.useState(false);

  React.useEffect(() => {
    if (data?.settings) {
      setFormState({
        autoLockMinutes: data.settings.autoLockMinutes,
        clipboardClearSeconds: data.settings.clipboardClearSeconds,
        lockOnTabHide: data.settings.lockOnTabHide,
        lockOnRouteLeave: data.settings.lockOnRouteLeave ?? false,
        lockOnWindowBlur: data.settings.lockOnWindowBlur ?? false,
        lockOnRefresh: data.settings.lockOnRefresh ?? true,
        shortcuts: { ...DEFAULT_VAULT_SHORTCUTS, ...(data.settings.shortcuts ?? {}) },
      });
    }
  }, [data]);

  const handleShortcutKeyDown = (
    field: keyof VaultShortcuts,
    event: React.KeyboardEvent<HTMLInputElement>,
  ) => {
    if (event.key === "Tab") return;
    if (event.key === "Escape") {
      event.currentTarget.blur();
      return;
    }
    event.preventDefault();
    event.stopPropagation();
    const binding = formatShortcutFromEvent(event.nativeEvent);
    if (!binding) return;
    setFormState((prev) => ({
      ...prev,
      shortcuts: { ...prev.shortcuts, [field]: binding },
    }));
  };

  const handleSave = async (e?: React.FormEvent) => {
    if (e) e.preventDefault();

    if (
      !Number.isInteger(formState.autoLockMinutes) ||
      formState.autoLockMinutes < 1 ||
      formState.autoLockMinutes > 120
    ) {
      toast.error("Auto-lock timeout must be an integer between 1 and 120 minutes");
      return;
    }
    if (
      !Number.isInteger(formState.clipboardClearSeconds) ||
      formState.clipboardClearSeconds < 10 ||
      formState.clipboardClearSeconds > 300
    ) {
      toast.error("Clipboard auto-clear delay must be an integer between 10 and 300 seconds");
      return;
    }

    setIsSubmitting(true);
    try {
      const updated = await api.put<VaultSettingsResponse>("/vault/settings", formState);
      toast.success("Vault settings saved successfully");
      await mutate(updated, { revalidate: false });
      if (updated?.settings) {
        updateVaultSessionSettings({
          autoLockMinutes: updated.settings.autoLockMinutes,
          clipboardClearSeconds: updated.settings.clipboardClearSeconds,
          lockOnTabHide: updated.settings.lockOnTabHide,
          lockOnRouteLeave: updated.settings.lockOnRouteLeave ?? false,
          lockOnWindowBlur: updated.settings.lockOnWindowBlur ?? false,
          lockOnRefresh: updated.settings.lockOnRefresh ?? true,
          shortcuts: {
            ...DEFAULT_VAULT_SHORTCUTS,
            ...(updated.settings.shortcuts ?? {}),
          },
        });
      }
      if (typeof BroadcastChannel !== "undefined" && updated?.settings) {
        try {
          const channel = new BroadcastChannel(VAULT_SETTINGS_CHANNEL_NAME);
          channel.postMessage({ type: "settings_updated", settings: updated.settings });
          channel.close();
        } catch {
          // Ignore BroadcastChannel errors in restricted environments
        }
      }
    } catch (err: unknown) {
      toast.error(err instanceof Error ? err.message : "Failed to save vault settings");
    } finally {
      setIsSubmitting(false);
    }
  };

  useSaveShortcut(handleSave, !isLoading && !error);

  if (isLoading) {
    return (
      <div className="space-y-4">
        <Skeleton className="h-64 w-full rounded-xl" />
      </div>
    );
  }

  if (error) {
    return (
      <Card>
        <CardHeader>
          <div className="flex items-center gap-2 text-destructive">
            <AlertCircle className="size-4" />
            <CardTitle>Failed to load Vault settings</CardTitle>
          </div>
          <CardDescription>
            {error instanceof Error ? error.message : "An unexpected error occurred."}
          </CardDescription>
        </CardHeader>
        <CardFooter>
          <Button
            type="button"
            variant="outline"
            iconStart={<RefreshCw />}
            onClick={() => void mutate()}
          >
            Retry
          </Button>
        </CardFooter>
      </Card>
    );
  }

  return (
    <div className="space-y-6">
      <form onSubmit={handleSave} className="space-y-6">
        <Card>
          <CardHeader className="border-b border-border/60">
            <div className="flex items-center gap-2.5">
              <Shield className="size-4 text-primary" />
              <div>
                <CardTitle>Vault Security & Session Policy</CardTitle>
                <CardDescription>
                  Configure automatic locking, clipboard hygiene, and keyboard shortcuts for your
                  zero-knowledge vault.
                </CardDescription>
              </div>
            </div>
          </CardHeader>

          <CardContent className="space-y-6 pt-2">
            <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
              <InputField
                label="Auto-Lock Timeout (Minutes)"
                hint="1–120 minutes"
                type="number"
                min={1}
                max={120}
                value={formState.autoLockMinutes}
                onChange={(e) => {
                  const parsed = parseInt(e.target.value, 10);
                  setFormState((prev) => ({
                    ...prev,
                    autoLockMinutes: Number.isNaN(parsed) ? 1 : parsed,
                  }));
                }}
              />
              <InputField
                label="Clipboard Auto-Clear Delay (Seconds)"
                hint="10–300 seconds"
                type="number"
                min={10}
                max={300}
                value={formState.clipboardClearSeconds}
                onChange={(e) => {
                  const parsed = parseInt(e.target.value, 10);
                  setFormState((prev) => ({
                    ...prev,
                    clipboardClearSeconds: Number.isNaN(parsed) ? 10 : parsed,
                  }));
                }}
              />
            </div>

            <div className="space-y-4 border-t border-border/60 pt-5">
              <div>
                <p className="text-xs font-medium text-foreground">Lock Triggers</p>
                <p className="text-xs text-muted-foreground">
                  Choose when the decrypted vault key is automatically cleared from memory.
                </p>
              </div>
              <div className="space-y-4">
                <InputSwitchField
                  label="Lock Vault When Leaving Vault Page"
                  description="Clear the decrypted key from memory when navigating to another page in the admin panel."
                  checked={formState.lockOnRouteLeave}
                  onCheckedChange={(checked) =>
                    setFormState((prev) => ({ ...prev, lockOnRouteLeave: checked }))
                  }
                />
                <InputSwitchField
                  label="Lock Vault When Browser Tab Is Hidden"
                  description="Immediately clear the decrypted key from memory when switching away from this browser tab."
                  checked={formState.lockOnTabHide}
                  onCheckedChange={(checked) =>
                    setFormState((prev) => ({ ...prev, lockOnTabHide: checked }))
                  }
                />
                <InputSwitchField
                  label="Lock Vault When Browser Window Loses Focus"
                  description="Immediately clear the decrypted key from memory when clicking outside the browser window."
                  checked={formState.lockOnWindowBlur}
                  onCheckedChange={(checked) =>
                    setFormState((prev) => ({ ...prev, lockOnWindowBlur: checked }))
                  }
                />
                <InputSwitchField
                  label="Lock Vault On Page Refresh"
                  description="Require your master password after reloading the page. Disable to keep the vault unlocked across refreshes until the auto-lock timeout expires."
                  checked={formState.lockOnRefresh}
                  onCheckedChange={(checked) =>
                    setFormState((prev) => ({ ...prev, lockOnRefresh: checked }))
                  }
                />
              </div>
            </div>

            <div className="space-y-4 border-t border-border/60 pt-5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <Keyboard className="size-4 text-primary" />
                  <div>
                    <p className="text-xs font-medium text-foreground">Keyboard Shortcuts</p>
                    <p className="text-xs text-muted-foreground">
                      Click any field and press a key combination to rebind.
                    </p>
                  </div>
                </div>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  iconStart={<RotateCcw />}
                  onClick={() =>
                    setFormState((prev) => ({ ...prev, shortcuts: { ...DEFAULT_VAULT_SHORTCUTS } }))
                  }
                >
                  Reset Defaults
                </Button>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
                {SHORTCUT_FIELDS.map(({ key, label }) => (
                  <InputField
                    key={key}
                    label={label}
                    readOnly
                    value={formState.shortcuts[key]}
                    placeholder="Press shortcut..."
                    className="font-mono cursor-pointer"
                    onKeyDown={(e) => handleShortcutKeyDown(key, e)}
                  />
                ))}
              </div>
            </div>
          </CardContent>

          <CardFooter className="justify-end">
            <Button type="submit" loading={isSubmitting} iconStart={<Save />} shortcut="save">
              {isSubmitting ? "Saving..." : "Save Vault Settings"}
            </Button>
          </CardFooter>
        </Card>
      </form>

      <VaultChangeMasterPasswordCard />
    </div>
  );
}
