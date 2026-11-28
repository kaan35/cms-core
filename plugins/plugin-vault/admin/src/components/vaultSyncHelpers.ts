import { ApiError, api } from "@cms/admin-shell";
import type { VaultBackupItem } from "../crypto/vaultBackup";
import {
  VAULT_CRYPTO_SCHEMA_VERSION,
  decryptVaultItemPayload,
  encryptVaultItemPayload,
} from "../crypto/vaultCrypto";
import { detectCursorRollback, type DecryptedVaultItemPayload } from "../crypto/vaultRuntime";
import {
  createVaultStorage,
  type CachedEncryptedVaultItem,
  type CachedVaultMeta,
} from "../crypto/vaultStorage";
import { detectClockSkew } from "../crypto/vaultTotp";
import type { DecryptedVaultItem } from "./useVault";

interface SyncResponse {
  items: CachedEncryptedVaultItem[];
  cursor: number;
  latestCursor: number;
  hasMore: boolean;
  manifestBlob: string | null;
  serverTime: string;
}

export interface SyncDeltaResult {
  items: DecryptedVaultItem[];
  failedDecryptCount: number;
  isOffline: boolean;
  rollbackWarning: boolean;
  clockSkewSeconds: number | null;
}

export interface DecryptCachedListResult {
  items: DecryptedVaultItem[];
  failedDecryptCount: number;
}

const MAX_PASSWORD_HISTORY = 5;
const MAX_SYNC_PAGES = 20;

export async function decryptCachedList(
  dek: CryptoKey,
  vaultId: string,
  cached: CachedEncryptedVaultItem[],
): Promise<DecryptCachedListResult> {
  const visible = cached.filter((item) => item.status !== "deleted");
  let failedDecryptCount = 0;
  const results = await Promise.all(
    visible.map(async (item): Promise<DecryptedVaultItem | null> => {
      try {
        const payload = await decryptVaultItemPayload<DecryptedVaultItemPayload>(
          dek,
          vaultId,
          item.id,
          item.encryptedBlob,
          item.schemaVersion,
        );
        return {
          id: item.id,
          revision: item.revision,
          status: item.status === "trashed" ? "trashed" : "active",
          updatedAt: item.updatedAt,
          ...(item.trashedAt ? { trashedAt: item.trashedAt } : {}),
          payload,
        };
      } catch {
        failedDecryptCount += 1;
        return null;
      }
    }),
  );
  const items = results
    .filter((entry): entry is DecryptedVaultItem => entry !== null)
    .sort((a, b) => a.payload.title.localeCompare(b.payload.title));
  return { items, failedDecryptCount };
}

export async function runDeltaSync(
  dek: CryptoKey,
  meta: CachedVaultMeta,
  options?: { forceFullResync?: boolean | undefined; retriedAfter410?: boolean | undefined },
): Promise<SyncDeltaResult> {
  const storage = createVaultStorage(meta.vaultId);
  const retriedAfter410 = Boolean(options?.retriedAfter410);
  try {
    const [syncState, cachedBefore] = await Promise.all([
      storage.getSyncState(),
      storage.getAllItems(),
    ]);
    const shouldFullResync =
      Boolean(options?.forceFullResync) ||
      (syncState.highestCursor > 0 && cachedBefore.length === 0);
    let cursor = shouldFullResync ? 0 : syncState.highestCursor;
    let latestCursor = cursor;
    let manifestBlob = syncState.manifestBlob;
    let serverTime: string | null = null;
    let lastHasMore = false;
    const allFetched: CachedEncryptedVaultItem[] = [];

    for (let page = 0; page < MAX_SYNC_PAGES; page += 1) {
      const res = await api.get<SyncResponse>(`/vault/sync?cursor=${cursor}&limit=200`);
      serverTime = res.serverTime;
      latestCursor = res.latestCursor;
      manifestBlob = res.manifestBlob;
      lastHasMore = res.hasMore;
      if (shouldFullResync) {
        if (res.items.length > 0) allFetched.push(...res.items);
      } else if (res.items.length > 0) {
        await storage.upsertItems(res.items);
      }
      cursor = res.cursor;
      if (!res.hasMore) break;
    }

    if (shouldFullResync) {
      await storage.clearSyncCache();
      if (allFetched.length > 0) {
        await storage.upsertItems(allFetched);
      }
    }

    const rollbackWarning = shouldFullResync
      ? false
      : detectCursorRollback(syncState.highestCursor, latestCursor);
    let clockSkewSeconds: number | null = null;
    if (serverTime) {
      const skew = detectClockSkew(serverTime);
      if (skew.skewed) clockSkewSeconds = skew.diffSeconds;
    }
    await storage.setSyncState({
      highestCursor: lastHasMore
        ? cursor
        : shouldFullResync
          ? latestCursor
          : Math.max(syncState.highestCursor, latestCursor),
      manifestBlob,
    });
    const { items, failedDecryptCount } = await decryptCachedList(
      dek,
      meta.vaultId,
      await storage.getAllItems(),
    );
    return { items, failedDecryptCount, isOffline: false, rollbackWarning, clockSkewSeconds };
  } catch (err: unknown) {
    if (err instanceof ApiError && err.status === 410 && !retriedAfter410) {
      await storage.clearSyncCache();
      return runDeltaSync(dek, meta, { forceFullResync: true, retriedAfter410: true });
    }
    if (err instanceof ApiError && (err.status === 401 || err.status === 403)) {
      throw err;
    }
    const { items, failedDecryptCount } = await decryptCachedList(
      dek,
      meta.vaultId,
      await storage.getAllItems(),
    );
    return {
      items,
      failedDecryptCount,
      isOffline: true,
      rollbackWarning: false,
      clockSkewSeconds: null,
    };
  }
}

export function buildPayloadWithHistory(
  payload: DecryptedVaultItemPayload,
  existing: DecryptedVaultItem,
  nowIso: string,
): DecryptedVaultItemPayload {
  const passwordChanged = existing.payload.password !== payload.password;
  const prevHistory = existing.payload.passwordHistory ?? [];
  const nextHistory =
    passwordChanged && existing.payload.password.length > 0
      ? [
          {
            password: existing.payload.password,
            changedAt: existing.payload.passwordChangedAt ?? existing.updatedAt,
          },
          ...prevHistory,
        ].slice(0, MAX_PASSWORD_HISTORY)
      : prevHistory;

  return {
    ...payload,
    passwordChangedAt: passwordChanged
      ? nowIso
      : (existing.payload.passwordChangedAt ?? existing.updatedAt),
    ...(nextHistory.length > 0 ? { passwordHistory: nextHistory } : {}),
  };
}

export async function createEncryptedItem(
  dek: CryptoKey,
  vaultId: string,
  payload: DecryptedVaultItemPayload,
): Promise<void> {
  const id = globalThis.crypto.randomUUID();
  const encryptedBlob = await encryptVaultItemPayload(
    dek,
    vaultId,
    id,
    payload,
    VAULT_CRYPTO_SCHEMA_VERSION,
  );
  await api.post("/vault/items", {
    id,
    encryptedBlob,
    schemaVersion: VAULT_CRYPTO_SCHEMA_VERSION,
    clientMutationId: globalThis.crypto.randomUUID(),
  });
}

export async function updateEncryptedItem(
  dek: CryptoKey,
  vaultId: string,
  itemId: string,
  expectedRevision: number,
  payload: DecryptedVaultItemPayload,
): Promise<void> {
  const encryptedBlob = await encryptVaultItemPayload(
    dek,
    vaultId,
    itemId,
    payload,
    VAULT_CRYPTO_SCHEMA_VERSION,
  );
  await api.put(`/vault/items/${itemId}`, {
    encryptedBlob,
    expectedRevision,
    schemaVersion: VAULT_CRYPTO_SCHEMA_VERSION,
    clientMutationId: globalThis.crypto.randomUUID(),
  });
}

export async function importEncryptedBatch(
  dek: CryptoKey,
  vaultId: string,
  incoming: VaultBackupItem[],
): Promise<number> {
  await Promise.all(
    incoming.map((entry) =>
      createEncryptedItem(dek, vaultId, {
        title: entry.title,
        username: entry.username,
        password: entry.password,
        url: entry.url,
        category: entry.category,
        notes: entry.notes,
        tags: entry.tags,
        ...(entry.totpSecret ? { totpSecret: entry.totpSecret } : {}),
        ...(entry.passwordChangedAt ? { passwordChangedAt: entry.passwordChangedAt } : {}),
        ...(entry.passwordHistory?.length ? { passwordHistory: entry.passwordHistory } : {}),
      }),
    ),
  );
  return incoming.length;
}
