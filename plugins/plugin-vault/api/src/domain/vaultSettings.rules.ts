import { validateWithSchema } from "@cms/core";
import { z } from "zod";

export const DEFAULT_VAULT_AUTO_LOCK_MINUTES = 5;
export const DEFAULT_VAULT_CLIPBOARD_CLEAR_SECONDS = 30;
export const DEFAULT_VAULT_LOCK_ON_TAB_HIDE = true;
export const DEFAULT_VAULT_LOCK_ON_ROUTE_LEAVE = false;
export const DEFAULT_VAULT_LOCK_ON_WINDOW_BLUR = false;
export const DEFAULT_VAULT_LOCK_ON_REFRESH = true;

export const DEFAULT_VAULT_SHORTCUTS = {
  lock: "Ctrl+Shift+L",
  copyUsername: "Ctrl+B",
  copyPassword: "Ctrl+C",
  copyTotp: "Ctrl+Shift+T",
  focusSearch: "/",
} as const;

export const VAULT_SETTING_KEYS = {
  AUTO_LOCK_MINUTES: "vault.autoLockMinutes",
  CLIPBOARD_CLEAR_SECONDS: "vault.clipboardClearSeconds",
  LOCK_ON_TAB_HIDE: "vault.lockOnTabHide",
  LOCK_ON_ROUTE_LEAVE: "vault.lockOnRouteLeave",
  LOCK_ON_WINDOW_BLUR: "vault.lockOnWindowBlur",
  LOCK_ON_REFRESH: "vault.lockOnRefresh",
  SHORTCUTS: "vault.shortcuts",
} as const;

export const VaultShortcutsSchema = z.object({
  lock: z.string().trim().min(1).max(32),
  copyUsername: z.string().trim().min(1).max(32),
  copyPassword: z.string().trim().min(1).max(32),
  copyTotp: z.string().trim().min(1).max(32),
  focusSearch: z.string().trim().min(1).max(32),
});

export type VaultShortcuts = z.infer<typeof VaultShortcutsSchema>;

export const VaultSettingsSchema = z.object({
  autoLockMinutes: z.number().int().min(1).max(120),
  clipboardClearSeconds: z.number().int().min(10).max(300),
  lockOnTabHide: z.boolean(),
  lockOnRouteLeave: z.boolean(),
  lockOnWindowBlur: z.boolean(),
  lockOnRefresh: z.boolean(),
  shortcuts: VaultShortcutsSchema,
});

export type VaultSettings = z.infer<typeof VaultSettingsSchema>;

export const UpdateVaultSettingsSchema = z.object({
  autoLockMinutes: VaultSettingsSchema.shape.autoLockMinutes.optional(),
  clipboardClearSeconds: VaultSettingsSchema.shape.clipboardClearSeconds.optional(),
  lockOnTabHide: VaultSettingsSchema.shape.lockOnTabHide.optional(),
  lockOnRouteLeave: VaultSettingsSchema.shape.lockOnRouteLeave.optional(),
  lockOnWindowBlur: VaultSettingsSchema.shape.lockOnWindowBlur.optional(),
  lockOnRefresh: VaultSettingsSchema.shape.lockOnRefresh.optional(),
  shortcuts: VaultShortcutsSchema.partial().optional(),
});

export type UpdateVaultSettingsInput = z.input<typeof UpdateVaultSettingsSchema>;
export type ValidatedUpdateVaultSettings = z.output<typeof UpdateVaultSettingsSchema>;

export const VaultSettingsResponseSchema = z.object({
  settings: VaultSettingsSchema,
});

export type VaultSettingsResponse = z.infer<typeof VaultSettingsResponseSchema>;

export function validateUpdateVaultSettings(data: unknown): ValidatedUpdateVaultSettings {
  return validateWithSchema(UpdateVaultSettingsSchema, data);
}
