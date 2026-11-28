import type { ISettingsService } from "@cms/core";
import type { FastifyReply, FastifyRequest } from "fastify";
import {
  DEFAULT_VAULT_AUTO_LOCK_MINUTES,
  DEFAULT_VAULT_CLIPBOARD_CLEAR_SECONDS,
  DEFAULT_VAULT_LOCK_ON_REFRESH,
  DEFAULT_VAULT_LOCK_ON_ROUTE_LEAVE,
  DEFAULT_VAULT_LOCK_ON_TAB_HIDE,
  DEFAULT_VAULT_LOCK_ON_WINDOW_BLUR,
  DEFAULT_VAULT_SHORTCUTS,
  VAULT_SETTING_KEYS,
  VaultShortcutsSchema,
  validateUpdateVaultSettings,
  type UpdateVaultSettingsInput,
  type VaultSettings,
  type VaultShortcuts,
} from "../domain/vaultSettings.rules.js";
import { requireInteractiveVaultOwner } from "./vaultAuthGuard.js";

const requireInteractiveUser = (request: FastifyRequest) =>
  requireInteractiveVaultOwner(request, "vault settings");

function ownerSettingKey(ownerId: string, baseKey: string): string {
  const suffix = baseKey.startsWith("vault.") ? baseKey.slice("vault.".length) : baseKey;
  return `vault:${ownerId}.${suffix}`;
}

export class VaultSettingsController {
  private readonly settings: ISettingsService;

  constructor(settings: ISettingsService) {
    this.settings = settings;
  }

  private mergeShortcuts(
    stored: unknown,
    override?: { [K in keyof VaultShortcuts]?: VaultShortcuts[K] | undefined },
  ): VaultShortcuts {
    const parsedStored = VaultShortcutsSchema.partial().safeParse(stored);
    const base = parsedStored.success ? parsedStored.data : {};

    return {
      lock: override?.lock ?? base.lock ?? DEFAULT_VAULT_SHORTCUTS.lock,
      copyUsername:
        override?.copyUsername ?? base.copyUsername ?? DEFAULT_VAULT_SHORTCUTS.copyUsername,
      copyPassword:
        override?.copyPassword ?? base.copyPassword ?? DEFAULT_VAULT_SHORTCUTS.copyPassword,
      copyTotp: override?.copyTotp ?? base.copyTotp ?? DEFAULT_VAULT_SHORTCUTS.copyTotp,
      focusSearch: override?.focusSearch ?? base.focusSearch ?? DEFAULT_VAULT_SHORTCUTS.focusSearch,
    };
  }

  private async readSettings(ownerId: string): Promise<VaultSettings> {
    const autoLockKey = ownerSettingKey(ownerId, VAULT_SETTING_KEYS.AUTO_LOCK_MINUTES);
    const clipboardKey = ownerSettingKey(ownerId, VAULT_SETTING_KEYS.CLIPBOARD_CLEAR_SECONDS);
    const lockOnTabHideKey = ownerSettingKey(ownerId, VAULT_SETTING_KEYS.LOCK_ON_TAB_HIDE);
    const lockOnRouteLeaveKey = ownerSettingKey(ownerId, VAULT_SETTING_KEYS.LOCK_ON_ROUTE_LEAVE);
    const lockOnWindowBlurKey = ownerSettingKey(ownerId, VAULT_SETTING_KEYS.LOCK_ON_WINDOW_BLUR);
    const lockOnRefreshKey = ownerSettingKey(ownerId, VAULT_SETTING_KEYS.LOCK_ON_REFRESH);
    const shortcutsKey = ownerSettingKey(ownerId, VAULT_SETTING_KEYS.SHORTCUTS);

    const raw = await this.settings.getMany({
      [autoLockKey]: DEFAULT_VAULT_AUTO_LOCK_MINUTES,
      [clipboardKey]: DEFAULT_VAULT_CLIPBOARD_CLEAR_SECONDS,
      [lockOnTabHideKey]: DEFAULT_VAULT_LOCK_ON_TAB_HIDE,
      [lockOnRouteLeaveKey]: DEFAULT_VAULT_LOCK_ON_ROUTE_LEAVE,
      [lockOnWindowBlurKey]: DEFAULT_VAULT_LOCK_ON_WINDOW_BLUR,
      [lockOnRefreshKey]: DEFAULT_VAULT_LOCK_ON_REFRESH,
      [shortcutsKey]: { ...DEFAULT_VAULT_SHORTCUTS },
    });

    const rawAutoLock = raw[autoLockKey];
    const rawClipboard = raw[clipboardKey];
    const rawLockOnTabHide = raw[lockOnTabHideKey];
    const rawLockOnRouteLeave = raw[lockOnRouteLeaveKey];
    const rawLockOnWindowBlur = raw[lockOnWindowBlurKey];
    const rawLockOnRefresh = raw[lockOnRefreshKey];

    return {
      autoLockMinutes:
        typeof rawAutoLock === "number" ? rawAutoLock : DEFAULT_VAULT_AUTO_LOCK_MINUTES,
      clipboardClearSeconds:
        typeof rawClipboard === "number" ? rawClipboard : DEFAULT_VAULT_CLIPBOARD_CLEAR_SECONDS,
      lockOnTabHide:
        typeof rawLockOnTabHide === "boolean" ? rawLockOnTabHide : DEFAULT_VAULT_LOCK_ON_TAB_HIDE,
      lockOnRouteLeave:
        typeof rawLockOnRouteLeave === "boolean"
          ? rawLockOnRouteLeave
          : DEFAULT_VAULT_LOCK_ON_ROUTE_LEAVE,
      lockOnWindowBlur:
        typeof rawLockOnWindowBlur === "boolean"
          ? rawLockOnWindowBlur
          : DEFAULT_VAULT_LOCK_ON_WINDOW_BLUR,
      lockOnRefresh:
        typeof rawLockOnRefresh === "boolean" ? rawLockOnRefresh : DEFAULT_VAULT_LOCK_ON_REFRESH,
      shortcuts: this.mergeShortcuts(raw[shortcutsKey]),
    };
  }

  async getSettings(request: FastifyRequest, reply: FastifyReply): Promise<void> {
    const ownerId = requireInteractiveUser(request);
    const settings = await this.readSettings(ownerId);
    return reply.status(200).send({ settings });
  }

  async updateSettings(
    request: FastifyRequest<{ Body: UpdateVaultSettingsInput }>,
    reply: FastifyReply,
  ): Promise<void> {
    const ownerId = requireInteractiveUser(request);
    const validated = validateUpdateVaultSettings(request.body);

    const updates: Array<Promise<void>> = [];

    if (validated.autoLockMinutes !== undefined) {
      updates.push(
        this.settings.set(
          ownerSettingKey(ownerId, VAULT_SETTING_KEYS.AUTO_LOCK_MINUTES),
          validated.autoLockMinutes,
        ),
      );
    }

    if (validated.clipboardClearSeconds !== undefined) {
      updates.push(
        this.settings.set(
          ownerSettingKey(ownerId, VAULT_SETTING_KEYS.CLIPBOARD_CLEAR_SECONDS),
          validated.clipboardClearSeconds,
        ),
      );
    }

    if (validated.lockOnTabHide !== undefined) {
      updates.push(
        this.settings.set(
          ownerSettingKey(ownerId, VAULT_SETTING_KEYS.LOCK_ON_TAB_HIDE),
          validated.lockOnTabHide,
        ),
      );
    }

    if (validated.lockOnRouteLeave !== undefined) {
      updates.push(
        this.settings.set(
          ownerSettingKey(ownerId, VAULT_SETTING_KEYS.LOCK_ON_ROUTE_LEAVE),
          validated.lockOnRouteLeave,
        ),
      );
    }

    if (validated.lockOnWindowBlur !== undefined) {
      updates.push(
        this.settings.set(
          ownerSettingKey(ownerId, VAULT_SETTING_KEYS.LOCK_ON_WINDOW_BLUR),
          validated.lockOnWindowBlur,
        ),
      );
    }

    if (validated.lockOnRefresh !== undefined) {
      updates.push(
        this.settings.set(
          ownerSettingKey(ownerId, VAULT_SETTING_KEYS.LOCK_ON_REFRESH),
          validated.lockOnRefresh,
        ),
      );
    }

    if (validated.shortcuts !== undefined) {
      const current = await this.readSettings(ownerId);
      const mergedShortcuts = this.mergeShortcuts(current.shortcuts, validated.shortcuts);
      updates.push(
        this.settings.set(ownerSettingKey(ownerId, VAULT_SETTING_KEYS.SHORTCUTS), mergedShortcuts),
      );
    }

    if (updates.length > 0) {
      await Promise.all(updates);
    }

    const settings = await this.readSettings(ownerId);
    return reply.status(200).send({ settings });
  }
}
