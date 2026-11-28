import { VaultLockController, broadcastVaultLock } from "../crypto/vaultRuntime";
import { DEFAULT_VAULT_SHORTCUTS } from "../crypto/vaultShortcuts";
import { createVaultStorage, type CachedVaultMeta } from "../crypto/vaultStorage";
import type { DecryptedVaultItem, VaultSettings } from "./useVault";

export interface VaultSessionSnapshot {
  dek: CryptoKey | null;
  meta: CachedVaultMeta | null;
  items: DecryptedVaultItem[];
  settings: VaultSettings;
}

export const DEFAULT_VAULT_SESSION_SETTINGS: VaultSettings = {
  autoLockMinutes: 5,
  clipboardClearSeconds: 30,
  lockOnTabHide: true,
  lockOnRouteLeave: false,
  lockOnWindowBlur: false,
  lockOnRefresh: true,
  shortcuts: DEFAULT_VAULT_SHORTCUTS,
};

let state: VaultSessionSnapshot = {
  dek: null,
  meta: null,
  items: [],
  settings: DEFAULT_VAULT_SESSION_SETTINGS,
};

const listeners = new Set<() => void>();
let activeController: VaultLockController | null = null;

function notify(): void {
  for (const listener of listeners) {
    listener();
  }
}

function stopLockController(): void {
  if (activeController !== null) {
    activeController.stop();
    activeController = null;
  }
}

function startLockController(): void {
  stopLockController();
  if (state.dek === null) {
    return;
  }
  activeController = new VaultLockController({
    autoLockMinutes: state.settings.autoLockMinutes,
    lockOnTabHide: state.settings.lockOnTabHide,
    lockOnWindowBlur: state.settings.lockOnWindowBlur,
    onLock: () => {
      lockVaultSession(false);
    },
  });
  activeController.start();
}

export function getVaultSessionSnapshot(): VaultSessionSnapshot {
  return state;
}

export function subscribeVaultSession(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function syncPersistedSessionKey(
  dek: CryptoKey | null,
  meta: CachedVaultMeta | null,
  settings: VaultSettings,
): void {
  if (!meta) {
    return;
  }
  if (dek && !settings.lockOnRefresh) {
    void createVaultStorage(meta.vaultId)
      .saveSessionKey(dek, Date.now() + settings.autoLockMinutes * 60_000)
      .catch(() => {});
  } else {
    void createVaultStorage(meta.vaultId)
      .clearSessionKey()
      .catch(() => {});
  }
}

export function setVaultSessionUnlocked(dek: CryptoKey, meta: CachedVaultMeta | null): void {
  state = {
    ...state,
    dek,
    meta,
  };
  syncPersistedSessionKey(dek, meta, state.settings);
  startLockController();
  notify();
}

export function setVaultSessionItems(items: DecryptedVaultItem[]): void {
  if (state.dek === null) return;
  state = {
    ...state,
    items,
  };
  notify();
}

export function setVaultSessionMeta(meta: CachedVaultMeta | null): void {
  state = {
    ...state,
    meta,
  };
  notify();
}

export function updateVaultSessionSettings(settings: VaultSettings): void {
  const prev = state.settings;
  const lockPolicyChanged =
    prev.autoLockMinutes !== settings.autoLockMinutes ||
    prev.lockOnTabHide !== settings.lockOnTabHide ||
    prev.lockOnWindowBlur !== settings.lockOnWindowBlur;

  state = {
    ...state,
    settings,
  };

  if (state.meta) {
    if (settings.lockOnRefresh) {
      void createVaultStorage(state.meta.vaultId)
        .clearSessionKey()
        .catch(() => {});
    } else if (state.dek !== null) {
      void createVaultStorage(state.meta.vaultId)
        .saveSessionKey(state.dek, Date.now() + settings.autoLockMinutes * 60_000)
        .catch(() => {});
    }
  }

  if (state.dek !== null && lockPolicyChanged) {
    startLockController();
  }

  notify();
}

export function lockVaultSession(broadcastAllTabs = false): void {
  const prevMeta = state.meta;
  syncPersistedSessionKey(null, prevMeta, state.settings);

  const controller = activeController;
  activeController = null;

  if (controller !== null) {
    if (broadcastAllTabs) {
      controller.lockAllTabs();
      controller.stop();
      return;
    }
    controller.stop();
  } else if (broadcastAllTabs) {
    broadcastVaultLock();
  }

  if (state.dek !== null || state.items.length > 0) {
    state = {
      ...state,
      dek: null,
      items: [],
    };
    notify();
  }
}
