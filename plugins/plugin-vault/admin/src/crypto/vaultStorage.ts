import type { VaultCryptoMeta } from "./vaultCrypto";

export const VAULT_STORAGE_DB_NAME = "cms-vault-cache";
const VAULT_STORAGE_DB_VERSION = 1;

const STORE_META = "meta";
const STORE_ITEMS = "items";
const STORE_SYNC_STATE = "syncState";
const STORE_OUTBOX = "outbox";
const STORE_SESSION = "session";
const OWNER_INDEX = "byOwner";

export type VaultCachedItemStatus = "active" | "trashed" | "deleted";

export type CachedVaultMeta = VaultCryptoMeta & {
  metaRevision: number;
};

export interface CachedEncryptedVaultItem {
  id: string;
  encryptedBlob: string;
  schemaVersion: number;
  revision: number;
  syncCursor: number;
  status: VaultCachedItemStatus;
  trashedAt?: string | undefined;
  deletedAt?: string | undefined;
  updatedAt: string;
}

export interface VaultSyncState {
  highestCursor: number;
  manifestBlob: string | null;
}

export type VaultMutationType = "create" | "update" | "trash" | "restore" | "permanent_delete";

export interface PendingVaultMutation {
  clientMutationId: string;
  type: VaultMutationType;
  itemId: string;
  encryptedBlob?: string | undefined;
  expectedRevision?: number | undefined;
  createdAt: string;
}

export interface VaultSessionKey {
  dek: CryptoKey;
  expiresAt: number;
}

export interface VaultStorage {
  getMeta: () => Promise<CachedVaultMeta | null>;
  setMeta: (meta: CachedVaultMeta) => Promise<void>;
  getAllItems: () => Promise<CachedEncryptedVaultItem[]>;
  upsertItems: (items: CachedEncryptedVaultItem[]) => Promise<void>;
  getSyncState: () => Promise<VaultSyncState>;
  setSyncState: (state: VaultSyncState) => Promise<void>;
  getOutbox: () => Promise<PendingVaultMutation[]>;
  enqueueOutbox: (mutation: PendingVaultMutation) => Promise<void>;
  removeOutbox: (clientMutationId: string) => Promise<void>;
  saveSessionKey: (dek: CryptoKey, expiresAt: number) => Promise<void>;
  loadSessionKey: () => Promise<VaultSessionKey | null>;
  clearSessionKey: () => Promise<void>;
  clearSyncCache: () => Promise<void>;
  clearAll: () => Promise<void>;
}

interface StoredMetaRecord {
  ownerKey: string;
  meta: CachedVaultMeta;
}

interface StoredSyncStateRecord {
  ownerKey: string;
  state: VaultSyncState;
}

interface StoredItemRecord {
  storageKey: string;
  ownerKey: string;
  item: CachedEncryptedVaultItem;
}

interface StoredOutboxRecord {
  storageKey: string;
  ownerKey: string;
  mutation: PendingVaultMutation;
}

interface StoredSessionKeyRecord {
  ownerKey: string;
  dek: CryptoKey;
  expiresAt: number;
}

interface MemoryBucket {
  meta: CachedVaultMeta | null;
  items: Map<string, CachedEncryptedVaultItem>;
  syncState: VaultSyncState;
  outbox: Map<string, PendingVaultMutation>;
  session: VaultSessionKey | null;
}

const memoryBuckets = new Map<string, MemoryBucket>();

function getMemoryBucket(ownerKey: string): MemoryBucket {
  const existing = memoryBuckets.get(ownerKey);
  if (existing !== undefined) {
    return existing;
  }
  const created: MemoryBucket = {
    meta: null,
    items: new Map<string, CachedEncryptedVaultItem>(),
    syncState: { highestCursor: 0, manifestBlob: null },
    outbox: new Map<string, PendingVaultMutation>(),
    session: null,
  };
  memoryBuckets.set(ownerKey, created);
  return created;
}

function buildCompositeKey(ownerKey: string, id: string): string {
  return `${ownerKey}::${id}`;
}

function cloneSyncState(state: VaultSyncState): VaultSyncState {
  return {
    highestCursor: state.highestCursor,
    manifestBlob: state.manifestBlob,
  };
}

function cloneItem(item: CachedEncryptedVaultItem): CachedEncryptedVaultItem {
  return {
    id: item.id,
    encryptedBlob: item.encryptedBlob,
    schemaVersion: item.schemaVersion,
    revision: item.revision,
    syncCursor: item.syncCursor,
    status: item.status,
    ...(item.trashedAt !== undefined ? { trashedAt: item.trashedAt } : {}),
    ...(item.deletedAt !== undefined ? { deletedAt: item.deletedAt } : {}),
    updatedAt: item.updatedAt,
  };
}

function cloneMutation(mutation: PendingVaultMutation): PendingVaultMutation {
  return {
    clientMutationId: mutation.clientMutationId,
    type: mutation.type,
    itemId: mutation.itemId,
    ...(mutation.encryptedBlob !== undefined ? { encryptedBlob: mutation.encryptedBlob } : {}),
    ...(mutation.expectedRevision !== undefined
      ? { expectedRevision: mutation.expectedRevision }
      : {}),
    createdAt: mutation.createdAt,
  };
}

function hasIndexedDb(): boolean {
  return (
    typeof globalThis.indexedDB !== "undefined" && typeof globalThis.indexedDB.open === "function"
  );
}

function openVaultDatabase(onVersionChange?: () => void): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = globalThis.indexedDB.open(VAULT_STORAGE_DB_NAME, VAULT_STORAGE_DB_VERSION);

    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(STORE_META)) {
        db.createObjectStore(STORE_META, { keyPath: "ownerKey" });
      }
      if (!db.objectStoreNames.contains(STORE_SYNC_STATE)) {
        db.createObjectStore(STORE_SYNC_STATE, { keyPath: "ownerKey" });
      }
      if (!db.objectStoreNames.contains(STORE_ITEMS)) {
        const itemsStore = db.createObjectStore(STORE_ITEMS, { keyPath: "storageKey" });
        itemsStore.createIndex(OWNER_INDEX, "ownerKey", { unique: false });
      }
      if (!db.objectStoreNames.contains(STORE_OUTBOX)) {
        const outboxStore = db.createObjectStore(STORE_OUTBOX, { keyPath: "storageKey" });
        outboxStore.createIndex(OWNER_INDEX, "ownerKey", { unique: false });
      }
      if (!db.objectStoreNames.contains(STORE_SESSION)) {
        db.createObjectStore(STORE_SESSION, { keyPath: "ownerKey" });
      }
    };

    request.onsuccess = () => {
      const db = request.result;
      db.onversionchange = () => {
        db.close();
        onVersionChange?.();
      };
      resolve(db);
    };

    request.onerror = () => {
      reject(request.error ?? new Error("Failed to open Vault IndexedDB database."));
    };
  });
}

function requestToPromise<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error("IndexedDB request failed."));
  });
}

function waitForTransaction(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error ?? new Error("IndexedDB transaction failed."));
    tx.onabort = () => reject(tx.error ?? new Error("IndexedDB transaction aborted."));
  });
}

function deleteByOwnerIndex(store: IDBObjectStore, ownerKey: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const index = store.index(OWNER_INDEX);
    const cursorRequest = index.openKeyCursor(IDBKeyRange.only(ownerKey));

    cursorRequest.onsuccess = () => {
      const cursor = cursorRequest.result;
      if (cursor === null) {
        resolve();
        return;
      }
      store.delete(cursor.primaryKey);
      cursor.continue();
    };

    cursorRequest.onerror = () => {
      reject(cursorRequest.error ?? new Error("Failed to clear owner records from IndexedDB."));
    };
  });
}

const storageCache = new Map<string, VaultStorage>();
const openDbClosers = new Set<() => Promise<void>>();

export async function purgeAllVaultStorage(): Promise<void> {
  memoryBuckets.clear();
  storageCache.clear();

  const closers = Array.from(openDbClosers);
  openDbClosers.clear();
  await Promise.allSettled(closers.map((close) => close()));

  if (
    typeof globalThis.indexedDB === "undefined" ||
    typeof globalThis.indexedDB.deleteDatabase !== "function"
  ) {
    return;
  }

  await new Promise<void>((resolve) => {
    try {
      const request = globalThis.indexedDB.deleteDatabase(VAULT_STORAGE_DB_NAME);
      request.onsuccess = () => resolve();
      request.onerror = () => resolve();
    } catch {
      resolve();
    }
  });
}

export function createVaultStorage(ownerKey: string): VaultStorage {
  const normalizedOwnerKey = ownerKey.trim();
  if (normalizedOwnerKey.length === 0) {
    throw new Error("ownerKey must be a non-empty string.");
  }

  const cached = storageCache.get(normalizedOwnerKey);
  if (cached) {
    return cached;
  }

  let dbPromise: Promise<IDBDatabase> | null = null;
  let useMemoryFallback = !hasIndexedDb();

  openDbClosers.add(async () => {
    const current = dbPromise;
    dbPromise = null;
    if (current !== null) {
      try {
        const db = await current;
        db.close();
      } catch {
        // Ignore already-closed or failed database handles
      }
    }
  });

  const getDatabase = async (): Promise<IDBDatabase | null> => {
    if (useMemoryFallback) {
      return null;
    }
    if (dbPromise === null) {
      dbPromise = openVaultDatabase(() => {
        dbPromise = null;
      });
    }
    try {
      return await dbPromise;
    } catch {
      useMemoryFallback = true;
      dbPromise = null;
      return null;
    }
  };

  const withFallback = async <T>(
    idbAction: (db: IDBDatabase) => Promise<T>,
    memoryAction: (bucket: MemoryBucket) => T,
  ): Promise<T> => {
    const db = await getDatabase();
    if (db !== null) {
      try {
        return await idbAction(db);
      } catch {
        useMemoryFallback = true;
        dbPromise = null;
      }
    }
    return memoryAction(getMemoryBucket(normalizedOwnerKey));
  };

  const storage: VaultStorage = {
    getMeta: async () =>
      withFallback(
        async (db) => {
          const tx = db.transaction(STORE_META, "readonly");
          const record = (await requestToPromise(
            tx.objectStore(STORE_META).get(normalizedOwnerKey),
          )) as StoredMetaRecord | undefined;
          return record ? { ...record.meta } : null;
        },
        (bucket) => (bucket.meta ? { ...bucket.meta } : null),
      ),

    setMeta: async (meta: CachedVaultMeta) => {
      const snapshot: CachedVaultMeta = { ...meta };
      await withFallback(
        async (db) => {
          const tx = db.transaction(STORE_META, "readwrite");
          const record: StoredMetaRecord = { ownerKey: normalizedOwnerKey, meta: snapshot };
          tx.objectStore(STORE_META).put(record);
          await waitForTransaction(tx);
        },
        (bucket) => {
          bucket.meta = snapshot;
        },
      );
    },

    getAllItems: async () =>
      withFallback(
        async (db) => {
          const tx = db.transaction(STORE_ITEMS, "readonly");
          const index = tx.objectStore(STORE_ITEMS).index(OWNER_INDEX);
          const records = (await requestToPromise(
            index.getAll(IDBKeyRange.only(normalizedOwnerKey)),
          )) as StoredItemRecord[];
          return records.map((record) => cloneItem(record.item));
        },
        (bucket) => Array.from(bucket.items.values(), (item) => cloneItem(item)),
      ),

    upsertItems: async (items: CachedEncryptedVaultItem[]) => {
      if (items.length === 0) {
        return;
      }
      const snapshots = items.map((item) => cloneItem(item));
      await withFallback(
        async (db) => {
          const tx = db.transaction(STORE_ITEMS, "readwrite");
          const store = tx.objectStore(STORE_ITEMS);
          for (const item of snapshots) {
            const record: StoredItemRecord = {
              storageKey: buildCompositeKey(normalizedOwnerKey, item.id),
              ownerKey: normalizedOwnerKey,
              item,
            };
            store.put(record);
          }
          await waitForTransaction(tx);
        },
        (bucket) => {
          for (const item of snapshots) {
            bucket.items.set(item.id, item);
          }
        },
      );
    },

    getSyncState: async () =>
      withFallback(
        async (db) => {
          const tx = db.transaction(STORE_SYNC_STATE, "readonly");
          const record = (await requestToPromise(
            tx.objectStore(STORE_SYNC_STATE).get(normalizedOwnerKey),
          )) as StoredSyncStateRecord | undefined;
          return record ? cloneSyncState(record.state) : { highestCursor: 0, manifestBlob: null };
        },
        (bucket) => cloneSyncState(bucket.syncState),
      ),

    setSyncState: async (state: VaultSyncState) => {
      const snapshot = cloneSyncState(state);
      await withFallback(
        async (db) => {
          const tx = db.transaction(STORE_SYNC_STATE, "readwrite");
          const record: StoredSyncStateRecord = { ownerKey: normalizedOwnerKey, state: snapshot };
          tx.objectStore(STORE_SYNC_STATE).put(record);
          await waitForTransaction(tx);
        },
        (bucket) => {
          bucket.syncState = snapshot;
        },
      );
    },

    getOutbox: async () =>
      withFallback(
        async (db) => {
          const tx = db.transaction(STORE_OUTBOX, "readonly");
          const index = tx.objectStore(STORE_OUTBOX).index(OWNER_INDEX);
          const records = (await requestToPromise(
            index.getAll(IDBKeyRange.only(normalizedOwnerKey)),
          )) as StoredOutboxRecord[];
          return records
            .map((record) => cloneMutation(record.mutation))
            .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
        },
        (bucket) =>
          Array.from(bucket.outbox.values(), (mutation) => cloneMutation(mutation)).sort((a, b) =>
            a.createdAt.localeCompare(b.createdAt),
          ),
      ),

    enqueueOutbox: async (mutation: PendingVaultMutation) => {
      const snapshot = cloneMutation(mutation);
      await withFallback(
        async (db) => {
          const tx = db.transaction(STORE_OUTBOX, "readwrite");
          const record: StoredOutboxRecord = {
            storageKey: buildCompositeKey(normalizedOwnerKey, snapshot.clientMutationId),
            ownerKey: normalizedOwnerKey,
            mutation: snapshot,
          };
          tx.objectStore(STORE_OUTBOX).put(record);
          await waitForTransaction(tx);
        },
        (bucket) => {
          bucket.outbox.set(snapshot.clientMutationId, snapshot);
        },
      );
    },

    removeOutbox: async (clientMutationId: string) => {
      await withFallback(
        async (db) => {
          const tx = db.transaction(STORE_OUTBOX, "readwrite");
          tx.objectStore(STORE_OUTBOX).delete(
            buildCompositeKey(normalizedOwnerKey, clientMutationId),
          );
          await waitForTransaction(tx);
        },
        (bucket) => {
          bucket.outbox.delete(clientMutationId);
        },
      );
    },

    saveSessionKey: async (dek: CryptoKey, expiresAt: number) => {
      await withFallback(
        async (db) => {
          const tx = db.transaction(STORE_SESSION, "readwrite");
          const record: StoredSessionKeyRecord = {
            ownerKey: normalizedOwnerKey,
            dek,
            expiresAt,
          };
          tx.objectStore(STORE_SESSION).put(record);
          await waitForTransaction(tx);
        },
        (bucket) => {
          bucket.session = { dek, expiresAt };
        },
      );
    },

    loadSessionKey: async () => {
      const record = await withFallback<VaultSessionKey | null>(
        async (db) => {
          const tx = db.transaction(STORE_SESSION, "readonly");
          const stored = (await requestToPromise(
            tx.objectStore(STORE_SESSION).get(normalizedOwnerKey),
          )) as StoredSessionKeyRecord | undefined;
          return stored ? { dek: stored.dek, expiresAt: stored.expiresAt } : null;
        },
        (bucket) => (bucket.session ? { ...bucket.session } : null),
      );
      if (record === null) {
        return null;
      }
      if (Date.now() >= record.expiresAt) {
        await storage.clearSessionKey();
        return null;
      }
      return record;
    },

    clearSessionKey: async () => {
      const existingBucket = memoryBuckets.get(normalizedOwnerKey);
      if (existingBucket !== undefined) {
        existingBucket.session = null;
      }
      await withFallback(
        async (db) => {
          const tx = db.transaction(STORE_SESSION, "readwrite");
          tx.objectStore(STORE_SESSION).delete(normalizedOwnerKey);
          await waitForTransaction(tx);
        },
        (bucket) => {
          bucket.session = null;
        },
      );
    },

    clearSyncCache: async () => {
      const existingBucket = memoryBuckets.get(normalizedOwnerKey);
      if (existingBucket !== undefined) {
        existingBucket.items.clear();
        existingBucket.syncState = { highestCursor: 0, manifestBlob: null };
      }
      const db = await getDatabase();
      if (db === null) {
        return;
      }
      try {
        const tx = db.transaction([STORE_ITEMS, STORE_SYNC_STATE], "readwrite");
        tx.objectStore(STORE_SYNC_STATE).delete(normalizedOwnerKey);
        await deleteByOwnerIndex(tx.objectStore(STORE_ITEMS), normalizedOwnerKey);
        await waitForTransaction(tx);
      } catch {
        useMemoryFallback = true;
        dbPromise = null;
      }
    },

    clearAll: async () => {
      memoryBuckets.delete(normalizedOwnerKey);
      const db = await getDatabase();
      if (db === null) {
        return;
      }
      try {
        const tx = db.transaction(
          [STORE_META, STORE_ITEMS, STORE_SYNC_STATE, STORE_OUTBOX, STORE_SESSION],
          "readwrite",
        );
        tx.objectStore(STORE_META).delete(normalizedOwnerKey);
        tx.objectStore(STORE_SYNC_STATE).delete(normalizedOwnerKey);
        tx.objectStore(STORE_SESSION).delete(normalizedOwnerKey);
        await Promise.all([
          deleteByOwnerIndex(tx.objectStore(STORE_ITEMS), normalizedOwnerKey),
          deleteByOwnerIndex(tx.objectStore(STORE_OUTBOX), normalizedOwnerKey),
        ]);
        await waitForTransaction(tx);
      } catch {
        useMemoryFallback = true;
        dbPromise = null;
      }
    },
  };

  storageCache.set(normalizedOwnerKey, storage);
  return storage;
}
