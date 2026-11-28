"use client";

import { ApiError, api, toast } from "@cms/admin-shell";
import * as React from "react";
import type { VaultBackupItem } from "../crypto/vaultBackup";
import {
  VAULT_SETTINGS_CHANNEL_NAME,
  copySecretWithAutoClear,
  type DecryptedVaultItemPayload,
} from "../crypto/vaultRuntime";
import { DEFAULT_VAULT_SHORTCUTS, type VaultShortcuts } from "../crypto/vaultShortcuts";
import { createVaultStorage, type CachedVaultMeta } from "../crypto/vaultStorage";
import type { VaultConflictResolution, VaultConflictSummary } from "./VaultConflictDialog";
import {
  getVaultSessionSnapshot,
  lockVaultSession,
  setVaultSessionItems,
  setVaultSessionMeta,
  setVaultSessionUnlocked,
  subscribeVaultSession,
  updateVaultSessionSettings,
} from "./vaultSessionStore";
import {
  buildPayloadWithHistory,
  createEncryptedItem,
  importEncryptedBatch,
  runDeltaSync,
  updateEncryptedItem,
} from "./vaultSyncHelpers";

export interface VaultSettings {
  autoLockMinutes: number;
  clipboardClearSeconds: number;
  lockOnTabHide: boolean;
  lockOnRouteLeave: boolean;
  lockOnWindowBlur: boolean;
  lockOnRefresh: boolean;
  shortcuts: VaultShortcuts;
}

interface VaultSettingsApiPayload {
  autoLockMinutes: number;
  clipboardClearSeconds: number;
  lockOnTabHide: boolean;
  lockOnRouteLeave?: boolean;
  lockOnWindowBlur?: boolean;
  lockOnRefresh?: boolean;
  shortcuts?: Partial<VaultShortcuts>;
}

export type VaultViewState = "loading" | "error" | "setup" | "locked" | "unlocked";

export interface DecryptedVaultItem {
  id: string;
  revision: number;
  status: "active" | "trashed";
  updatedAt: string;
  trashedAt?: string | undefined;
  payload: DecryptedVaultItemPayload;
}

export interface VaultConflictState {
  summary: VaultConflictSummary;
  pendingPayload: DecryptedVaultItemPayload;
}

export function useVault() {
  const session = React.useSyncExternalStore(
    subscribeVaultSession,
    getVaultSessionSnapshot,
    getVaultSessionSnapshot,
  );
  const { dek, meta, items, settings } = session;

  const [isLoadingMeta, setIsLoadingMeta] = React.useState(
    () => getVaultSessionSnapshot().meta === null,
  );
  const [metaError, setMetaError] = React.useState<string | null>(null);
  const [isSyncing, setIsSyncing] = React.useState(false);
  const [isOffline, setIsOffline] = React.useState(false);
  const [failedDecryptCount, setFailedDecryptCount] = React.useState(0);
  const [clockSkewSeconds, setClockSkewSeconds] = React.useState<number | null>(null);
  const [rollbackWarning, setRollbackWarning] = React.useState(false);
  const [conflictState, setConflictState] = React.useState<VaultConflictState | null>(null);
  const [isResolvingConflict, setIsResolvingConflict] = React.useState(false);

  const lockOnRouteLeaveRef = React.useRef(settings.lockOnRouteLeave);
  lockOnRouteLeaveRef.current = settings.lockOnRouteLeave;
  const clipboardCancelRef = React.useRef<(() => void) | null>(null);

  React.useEffect(() => {
    return () => {
      clipboardCancelRef.current?.();
      clipboardCancelRef.current = null;
      if (lockOnRouteLeaveRef.current) {
        lockVaultSession(false);
      }
    };
  }, []);

  React.useEffect(() => {
    if (!dek) {
      setConflictState(null);
      setFailedDecryptCount(0);
    }
  }, [dek]);

  const applyIncomingSettings = React.useCallback(
    (incoming: VaultSettingsApiPayload): VaultSettings => {
      const resolved: VaultSettings = {
        autoLockMinutes: incoming.autoLockMinutes,
        clipboardClearSeconds: incoming.clipboardClearSeconds,
        lockOnTabHide: incoming.lockOnTabHide,
        lockOnRouteLeave: incoming.lockOnRouteLeave ?? false,
        lockOnWindowBlur: incoming.lockOnWindowBlur ?? false,
        lockOnRefresh: incoming.lockOnRefresh ?? true,
        shortcuts: {
          ...DEFAULT_VAULT_SHORTCUTS,
          ...(incoming.shortcuts ?? {}),
        },
      };
      updateVaultSessionSettings(resolved);
      return resolved;
    },
    [],
  );

  const syncNow = React.useCallback(
    async (overrideDek?: CryptoKey, overrideMeta?: CachedVaultMeta, forceFullResync = false) => {
      const current = getVaultSessionSnapshot();
      const activeDek = overrideDek ?? current.dek;
      const activeMeta = overrideMeta ?? current.meta;
      if (!activeDek || !activeMeta) return [];
      setIsSyncing(true);
      try {
        const result = await runDeltaSync(activeDek, activeMeta, { forceFullResync });
        if (getVaultSessionSnapshot().dek !== activeDek) return [];
        setVaultSessionItems(result.items);
        setFailedDecryptCount(result.failedDecryptCount);
        setIsOffline(result.isOffline);
        setRollbackWarning(result.rollbackWarning);
        setClockSkewSeconds(result.clockSkewSeconds);
        return result.items;
      } catch (err: unknown) {
        if (err instanceof ApiError && (err.status === 401 || err.status === 403)) {
          lockVaultSession(false);
          toast.error("Your session expired. Please sign in again.");
          return [];
        }
        throw err;
      } finally {
        setIsSyncing(false);
      }
    },
    [],
  );

  const loadBootstrap = React.useCallback(
    async (isCancelled?: () => boolean) => {
      if (getVaultSessionSnapshot().meta === null) {
        setIsLoadingMeta(true);
      }
      setMetaError(null);
      const [metaRes, settingsRes] = await Promise.allSettled([
        api.get<{ initialized: boolean; meta?: CachedVaultMeta }>("/vault/meta"),
        api.get<{ settings: VaultSettingsApiPayload }>("/vault/settings"),
      ]);
      if (isCancelled?.()) return;
      let resolvedLockOnRefresh = getVaultSessionSnapshot().settings.lockOnRefresh;
      if (settingsRes.status === "fulfilled" && settingsRes.value?.settings) {
        const resolved = applyIncomingSettings(settingsRes.value.settings);
        resolvedLockOnRefresh = resolved.lockOnRefresh;
      }
      if (metaRes.status === "rejected") {
        setMetaError(
          metaRes.reason instanceof Error
            ? metaRes.reason.message
            : "Failed to load vault metadata.",
        );
        setIsLoadingMeta(false);
        return;
      }
      const fetchedMeta = metaRes.value.initialized ? (metaRes.value.meta ?? null) : null;
      setVaultSessionMeta(fetchedMeta);
      if (fetchedMeta) {
        const storage = createVaultStorage(fetchedMeta.vaultId);
        await storage.setMeta(fetchedMeta);
        if (isCancelled?.()) return;
        if (!getVaultSessionSnapshot().dek && !resolvedLockOnRefresh) {
          const restored = await storage.loadSessionKey();
          if (isCancelled?.()) return;
          if (restored !== null) {
            setVaultSessionUnlocked(restored.dek, fetchedMeta);
            await syncNow(restored.dek, fetchedMeta);
          }
        }
      }
      if (isCancelled?.()) return;
      setIsLoadingMeta(false);
    },
    [applyIncomingSettings, syncNow],
  );

  React.useEffect(() => {
    let cancelled = false;
    void loadBootstrap(() => cancelled);
    return () => {
      cancelled = true;
    };
  }, [loadBootstrap]);

  React.useEffect(() => {
    if (typeof BroadcastChannel === "undefined") return;
    let channel: BroadcastChannel | null = null;
    try {
      channel = new BroadcastChannel(VAULT_SETTINGS_CHANNEL_NAME);
      const handleMessage = (event: MessageEvent<unknown>) => {
        const data = event.data as {
          type?: unknown;
          settings?: VaultSettingsApiPayload;
        } | null;
        if (data?.type === "settings_updated" && data.settings) {
          applyIncomingSettings(data.settings);
        }
      };
      channel.addEventListener("message", handleMessage);
      return () => {
        channel?.removeEventListener("message", handleMessage);
        channel?.close();
      };
    } catch {
      return;
    }
  }, [applyIncomingSettings]);

  const handleInitialized = React.useCallback(
    async (newMeta: CachedVaultMeta, newDek: CryptoKey) => {
      setVaultSessionUnlocked(newDek, newMeta);
      await createVaultStorage(newMeta.vaultId).setMeta(newMeta);
      await syncNow(newDek, newMeta);
    },
    [syncNow],
  );

  const handleUnlocked = React.useCallback(
    async (unlockedDek: CryptoKey) => {
      const currentMeta = getVaultSessionSnapshot().meta;
      setVaultSessionUnlocked(unlockedDek, currentMeta);
      const tasks: Array<Promise<unknown>> = [
        api
          .get<{ settings: VaultSettingsApiPayload }>("/vault/settings")
          .then((res) => {
            if (res?.settings) applyIncomingSettings(res.settings);
          })
          .catch(() => {}),
      ];
      if (currentMeta) tasks.push(syncNow(unlockedDek, currentMeta));
      await Promise.all(tasks);
    },
    [applyIncomingSettings, syncNow],
  );

  const lockVault = React.useCallback(() => {
    clipboardCancelRef.current?.();
    clipboardCancelRef.current = null;
    lockVaultSession(true);
    setConflictState(null);
    setFailedDecryptCount(0);
  }, []);

  const saveItem = React.useCallback(
    async (payload: DecryptedVaultItemPayload, existing?: DecryptedVaultItem): Promise<boolean> => {
      if (!dek || !meta) return false;
      const nowIso = new Date().toISOString();
      if (!existing) {
        await createEncryptedItem(dek, meta.vaultId, { ...payload, passwordChangedAt: nowIso });
        toast.success("Credential saved to vault.");
        await syncNow();
        return true;
      }
      const nextPayload = buildPayloadWithHistory(payload, existing, nowIso);
      try {
        await updateEncryptedItem(dek, meta.vaultId, existing.id, existing.revision, nextPayload);
        toast.success("Credential updated.");
        await syncNow();
        return true;
      } catch (err: unknown) {
        if (err instanceof ApiError && err.status === 409) {
          const refreshed = await syncNow();
          const serverVer = refreshed.find((entry) => entry.id === existing.id);
          setConflictState({
            summary: {
              itemId: existing.id,
              localTitle: nextPayload.title,
              serverTitle: serverVer?.payload.title ?? existing.payload.title,
              localRevision: existing.revision,
              serverRevision: serverVer?.revision ?? existing.revision + 1,
              serverUpdatedAt: serverVer?.updatedAt ?? nowIso,
            },
            pendingPayload: nextPayload,
          });
          return false;
        }
        throw err;
      }
    },
    [dek, meta, syncNow],
  );

  const trashItem = React.useCallback(
    async (item: DecryptedVaultItem) => {
      try {
        await api.delete(`/vault/items/${item.id}`, {
          body: {
            expectedRevision: item.revision,
            clientMutationId: globalThis.crypto.randomUUID(),
          },
        });
        toast.success("Moved to trash.");
        await syncNow();
      } catch (err: unknown) {
        toast.error(err instanceof Error ? err.message : "Failed to move credential to trash.");
      }
    },
    [syncNow],
  );

  const restoreItem = React.useCallback(
    async (item: DecryptedVaultItem) => {
      try {
        await api.post(`/vault/items/${item.id}/restore`, {
          expectedRevision: item.revision,
          clientMutationId: globalThis.crypto.randomUUID(),
        });
        toast.success("Credential restored.");
        await syncNow();
      } catch (err: unknown) {
        toast.error(err instanceof Error ? err.message : "Failed to restore credential.");
      }
    },
    [syncNow],
  );

  const permanentlyDeleteItem = React.useCallback(
    async (item: DecryptedVaultItem) => {
      try {
        await api.delete(`/vault/items/${item.id}/permanent`, {
          body: {
            expectedRevision: item.revision,
            clientMutationId: globalThis.crypto.randomUUID(),
          },
        });
        toast.success("Credential permanently deleted.");
        await syncNow();
      } catch (err: unknown) {
        toast.error(
          err instanceof Error ? err.message : "Failed to permanently delete credential.",
        );
      }
    },
    [syncNow],
  );

  const resolveConflict = React.useCallback(
    async (resolution: VaultConflictResolution) => {
      if (!conflictState || !dek || !meta) return;
      setIsResolvingConflict(true);
      try {
        if (resolution === "keep_mine") {
          await updateEncryptedItem(
            dek,
            meta.vaultId,
            conflictState.summary.itemId,
            conflictState.summary.serverRevision,
            conflictState.pendingPayload,
          );
          toast.success("Saved your version.");
        } else if (resolution === "keep_both") {
          await createEncryptedItem(dek, meta.vaultId, {
            ...conflictState.pendingPayload,
            title: `${conflictState.pendingPayload.title} (Copy)`,
          });
          toast.success("Saved your changes as a copy.");
        } else {
          toast.success("Kept server version.");
        }
        setConflictState(null);
        await syncNow();
      } catch (err: unknown) {
        toast.error(err instanceof Error ? err.message : "Failed to resolve conflict.");
      } finally {
        setIsResolvingConflict(false);
      }
    },
    [conflictState, dek, meta, syncNow],
  );

  const copySecret = React.useCallback(
    async (secret: string, label = "Secret") => {
      try {
        clipboardCancelRef.current?.();
        clipboardCancelRef.current = null;
        const cancel = await copySecretWithAutoClear(secret, settings.clipboardClearSeconds);
        clipboardCancelRef.current = cancel;
        toast.success(`${label} copied (clears in ${settings.clipboardClearSeconds}s).`);
      } catch (err: unknown) {
        toast.error(err instanceof Error ? err.message : "Failed to copy to clipboard.");
      }
    },
    [settings.clipboardClearSeconds],
  );

  const importItemsBatch = React.useCallback(
    async (incoming: VaultBackupItem[]): Promise<number> => {
      if (!dek || !meta || incoming.length === 0) return 0;
      const count = await importEncryptedBatch(dek, meta.vaultId, incoming);
      await syncNow();
      return count;
    },
    [dek, meta, syncNow],
  );

  const viewState: VaultViewState = isLoadingMeta
    ? "loading"
    : metaError
      ? "error"
      : !meta
        ? "setup"
        : !dek
          ? "locked"
          : "unlocked";

  return {
    viewState,
    meta,
    dek,
    settings,
    items,
    metaError,
    isSyncing,
    isOffline,
    failedDecryptCount,
    clockSkewSeconds,
    rollbackWarning,
    conflictState,
    isResolvingConflict,
    clearConflict: () => setConflictState(null),
    retryLoad: () => loadBootstrap(),
    handleInitialized,
    handleUnlocked,
    lockVault,
    syncNow,
    saveItem,
    trashItem,
    restoreItem,
    permanentlyDeleteItem,
    resolveConflict,
    copySecret,
    importItemsBatch,
  };
}
