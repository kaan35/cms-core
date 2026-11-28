import type { CoreServices, ICache, IDatabase } from "@cms/core";
import {
  ConfigService,
  EVENTS,
  ForbiddenError,
  HookManager,
  PERMISSIONS,
  UnauthorizedError,
  registerZodValidation,
  stubLogger,
} from "@cms/core";
import { createInMemoryCache, createInMemoryDb } from "@cms/core/testing";
import Fastify, { type FastifyInstance, type FastifyRequest } from "fastify";
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { MIN_VAULT_KDF_ITERATIONS, VAULT_KDF_PBKDF2_SHA512 } from "./domain/vaultMeta.rules.js";
import {
  MAX_VAULT_BLOB_LENGTH,
  VAULT_SYNC_EVENTS,
  type VaultSyncItemDoc,
} from "./domain/vaultSync.rules.js";
import { registerVaultPlugin } from "./index.js";
import { initVaultMigration } from "./migrations/202601070000_init_vault.js";
import { vaultZeroKnowledgeIndexesMigration } from "./migrations/202611240001_vault_zero_knowledge_indexes.js";
import { VaultSyncRepository } from "./repositories/vaultSyncRepository.js";

const TEST_VAULT_SECRET = "test-vault-secret-key-32-chars-long-min";
const SAMPLE_BLOB_1 = "YWVzLTI1Ni1nY20tY2lwaGVydGV4dC1pdGVtLTE=";
const SAMPLE_BLOB_2 = "YWVzLTI1Ni1nY20tY2lwaGVydGV4dC1pdGVtLTI=";
const SAMPLE_BLOB_3 = "YWVzLTI1Ni1nY20tY2lwaGVydGV4dC1pdGVtLTM=";
const SAMPLE_MANIFEST_1 = "ZW5jcnlwdGVkLW1hbmlmZXN0LWJsb2ItdjE=";
const SAMPLE_MANIFEST_2 = "ZW5jcnlwdGVkLW1hbmlmZXN0LWJsb2ItdjI=";

async function createTestApp(): Promise<{
  app: FastifyInstance;
  db: IDatabase;
  cache: ICache;
  hooks: HookManager;
  syncRepo: VaultSyncRepository;
}> {
  const db = createInMemoryDb();
  const cache = createInMemoryCache();
  await initVaultMigration.up(db);
  await vaultZeroKnowledgeIndexesMigration.up(db);

  const hooks = new HookManager();
  const app = Fastify();
  registerZodValidation(app);

  app.decorate("authenticate", async (req: FastifyRequest) => {
    const userId = req.headers["x-test-user"] ? String(req.headers["x-test-user"]) : undefined;
    if (!userId) {
      throw new UnauthorizedError("Unauthorized");
    }

    const perms = req.headers["x-test-perms"]
      ? String(req.headers["x-test-perms"])
          .split(",")
          .map((p) => p.trim())
          .filter(Boolean)
      : [PERMISSIONS.VAULT.READ, PERMISSIONS.VAULT.WRITE];

    const sessionId = req.headers["x-test-session"]
      ? String(req.headers["x-test-session"])
      : "session-interactive-1";

    req.user = {
      id: userId,
      email: `${userId}@example.com`,
      permissions: perms,
      sessionId,
    };
  });

  app.decorate("verifyCsrf", async () => {});

  app.decorate("checkPermission", (requiredPerm: string) => {
    return async (req: FastifyRequest) => {
      if (!req.user?.permissions?.includes(requiredPerm) && !req.user?.permissions?.includes("*")) {
        throw new ForbiddenError("Forbidden");
      }
    };
  });

  const config = new ConfigService({
    VAULT_SECRET: TEST_VAULT_SECRET,
  });

  const services = {
    db,
    cache,
    logger: stubLogger,
    hooks,
    config,
  } as unknown as CoreServices;

  await registerVaultPlugin(app, services);
  await app.ready();

  return { app, db, cache, hooks, syncRepo: new VaultSyncRepository(db, cache) };
}

describe("Vault Encrypted Item Storage & Cursor-Based Delta Sync API", () => {
  it("supports create, update, and cursor-based delta sync with pagination and manifestBlob", async () => {
    const { app, hooks } = await createTestApp();
    const emittedEvents: Array<{ event: string; payload: Record<string, unknown> }> = [];

    hooks.on(VAULT_SYNC_EVENTS.ITEM_CREATED, async (payload) => {
      emittedEvents.push({
        event: VAULT_SYNC_EVENTS.ITEM_CREATED,
        payload: payload as Record<string, unknown>,
      });
    });
    hooks.on(VAULT_SYNC_EVENTS.ITEM_UPDATED, async (payload) => {
      emittedEvents.push({
        event: VAULT_SYNC_EVENTS.ITEM_UPDATED,
        payload: payload as Record<string, unknown>,
      });
    });

    const create1 = await app.inject({
      method: "POST",
      url: "/vault/items",
      headers: { "x-test-user": "user-a" },
      payload: {
        id: "item-1",
        encryptedBlob: SAMPLE_BLOB_1,
        manifestBlob: SAMPLE_MANIFEST_1,
      },
    });
    assert.equal(create1.statusCode, 201);
    const created1 = (create1.json() as { item: VaultSyncItemDoc }).item;
    assert.equal(created1.id, "item-1");
    assert.equal(created1.revision, 1);
    assert.equal(created1.syncCursor, 1);
    assert.equal(created1.status, "active");

    const create2 = await app.inject({
      method: "POST",
      url: "/vault/items",
      headers: { "x-test-user": "user-a" },
      payload: {
        id: "item-2",
        encryptedBlob: SAMPLE_BLOB_2,
      },
    });
    assert.equal(create2.statusCode, 201);
    const created2 = (create2.json() as { item: VaultSyncItemDoc }).item;
    assert.equal(created2.syncCursor, 2);

    const update1 = await app.inject({
      method: "PUT",
      url: "/vault/items/item-1",
      headers: { "x-test-user": "user-a" },
      payload: {
        encryptedBlob: SAMPLE_BLOB_3,
        expectedRevision: 1,
        manifestBlob: SAMPLE_MANIFEST_2,
      },
    });
    assert.equal(update1.statusCode, 200);
    const updated1 = (update1.json() as { item: VaultSyncItemDoc }).item;
    assert.equal(updated1.revision, 2);
    assert.equal(updated1.syncCursor, 3);
    assert.equal(updated1.encryptedBlob, SAMPLE_BLOB_3);

    // Never leak blobs in hook events
    for (const entry of emittedEvents) {
      assert.equal(entry.payload["encryptedBlob"], undefined);
      assert.equal(entry.payload["manifestBlob"], undefined);
    }

    // Page 1 of delta sync (limit=1)
    const syncPage1 = await app.inject({
      method: "GET",
      url: "/vault/sync?cursor=0&limit=1",
      headers: { "x-test-user": "user-a" },
    });
    assert.equal(syncPage1.statusCode, 200);
    const page1 = syncPage1.json() as {
      items: VaultSyncItemDoc[];
      cursor: number;
      latestCursor: number;
      hasMore: boolean;
      manifestBlob: string | null;
      serverTime: string;
    };
    assert.equal(page1.items.length, 1);
    assert.equal(page1.items[0]!.id, "item-2");
    assert.equal(page1.cursor, 2);
    assert.equal(page1.latestCursor, 3);
    assert.equal(page1.hasMore, true);
    assert.equal(page1.manifestBlob, SAMPLE_MANIFEST_2);
    assert.ok(page1.serverTime.length > 0);

    // Page 2 of delta sync
    const syncPage2 = await app.inject({
      method: "GET",
      url: `/vault/sync?cursor=${page1.cursor}&limit=10`,
      headers: { "x-test-user": "user-a" },
    });
    assert.equal(syncPage2.statusCode, 200);
    const page2 = syncPage2.json() as {
      items: VaultSyncItemDoc[];
      cursor: number;
      latestCursor: number;
      hasMore: boolean;
    };
    assert.equal(page2.items.length, 1);
    assert.equal(page2.items[0]!.id, "item-1");
    assert.equal(page2.items[0]!.revision, 2);
    assert.equal(page2.cursor, 3);
    assert.equal(page2.latestCursor, 3);
    assert.equal(page2.hasMore, false);
  });

  it("returns 409 Conflict with currentItem on stale expectedRevision", async () => {
    const { app } = await createTestApp();

    const createRes = await app.inject({
      method: "POST",
      url: "/vault/items",
      headers: { "x-test-user": "user-a" },
      payload: { id: "item-conflict", encryptedBlob: SAMPLE_BLOB_1 },
    });
    assert.equal(createRes.statusCode, 201);

    const firstUpdate = await app.inject({
      method: "PUT",
      url: "/vault/items/item-conflict",
      headers: { "x-test-user": "user-a" },
      payload: { encryptedBlob: SAMPLE_BLOB_2, expectedRevision: 1 },
    });
    assert.equal(firstUpdate.statusCode, 200);

    const staleUpdate = await app.inject({
      method: "PUT",
      url: "/vault/items/item-conflict",
      headers: { "x-test-user": "user-a" },
      payload: { encryptedBlob: SAMPLE_BLOB_3, expectedRevision: 1 },
    });
    assert.equal(staleUpdate.statusCode, 409);
    const body = staleUpdate.json() as {
      error: string;
      code: string;
      currentItem: VaultSyncItemDoc;
    };
    assert.equal(body.code, "CONFLICT");
    assert.equal(body.currentItem.id, "item-conflict");
    assert.equal(body.currentItem.revision, 2);
    assert.equal(body.currentItem.encryptedBlob, SAMPLE_BLOB_2);
  });

  it("enforces idempotency via clientMutationId on create and update", async () => {
    const { app } = await createTestApp();

    const create1 = await app.inject({
      method: "POST",
      url: "/vault/items",
      headers: { "x-test-user": "user-a" },
      payload: {
        encryptedBlob: SAMPLE_BLOB_1,
        clientMutationId: "mut-create-1",
      },
    });
    assert.equal(create1.statusCode, 201);
    const item1 = (create1.json() as { item: VaultSyncItemDoc }).item;

    const createRetry = await app.inject({
      method: "POST",
      url: "/vault/items",
      headers: { "x-test-user": "user-a" },
      payload: {
        encryptedBlob: SAMPLE_BLOB_1,
        clientMutationId: "mut-create-1",
      },
    });
    assert.equal(createRetry.statusCode, 201);
    const item1Retry = (createRetry.json() as { item: VaultSyncItemDoc }).item;
    assert.equal(item1Retry.id, item1.id);
    assert.equal(item1Retry.revision, 1);
    assert.equal(item1Retry.syncCursor, item1.syncCursor);

    const update1 = await app.inject({
      method: "PUT",
      url: `/vault/items/${item1.id}`,
      headers: { "x-test-user": "user-a" },
      payload: {
        encryptedBlob: SAMPLE_BLOB_2,
        expectedRevision: 1,
        clientMutationId: "mut-update-1",
      },
    });
    assert.equal(update1.statusCode, 200);
    const updated = (update1.json() as { item: VaultSyncItemDoc }).item;
    assert.equal(updated.revision, 2);

    const updateRetry = await app.inject({
      method: "PUT",
      url: `/vault/items/${item1.id}`,
      headers: { "x-test-user": "user-a" },
      payload: {
        encryptedBlob: SAMPLE_BLOB_2,
        expectedRevision: 1,
        clientMutationId: "mut-update-1",
      },
    });
    assert.equal(updateRetry.statusCode, 200);
    const updatedRetry = (updateRetry.json() as { item: VaultSyncItemDoc }).item;
    assert.equal(updatedRetry.revision, 2);
    assert.equal(updatedRetry.syncCursor, updated.syncCursor);
  });

  it("supports trash, restore, and permanent delete producing an empty-blob tombstone", async () => {
    const { app } = await createTestApp();

    const createRes = await app.inject({
      method: "POST",
      url: "/vault/items",
      headers: { "x-test-user": "user-a" },
      payload: { id: "item-lifecycle", encryptedBlob: SAMPLE_BLOB_1 },
    });
    assert.equal(createRes.statusCode, 201);

    const trashRes = await app.inject({
      method: "DELETE",
      url: "/vault/items/item-lifecycle",
      headers: { "x-test-user": "user-a" },
      payload: { expectedRevision: 1 },
    });
    assert.equal(trashRes.statusCode, 200);
    const trashed = (trashRes.json() as { item: VaultSyncItemDoc }).item;
    assert.equal(trashed.status, "trashed");
    assert.equal(trashed.revision, 2);
    assert.ok(trashed.trashedAt);

    const restoreRes = await app.inject({
      method: "POST",
      url: "/vault/items/item-lifecycle/restore",
      headers: { "x-test-user": "user-a" },
      payload: { expectedRevision: 2 },
    });
    assert.equal(restoreRes.statusCode, 200);
    const restored = (restoreRes.json() as { item: VaultSyncItemDoc }).item;
    assert.equal(restored.status, "active");
    assert.equal(restored.revision, 3);
    assert.equal(restored.trashedAt, undefined);

    const deleteRes = await app.inject({
      method: "DELETE",
      url: "/vault/items/item-lifecycle/permanent",
      headers: { "x-test-user": "user-a" },
      payload: { expectedRevision: 3 },
    });
    assert.equal(deleteRes.statusCode, 200);
    const deleted = (deleteRes.json() as { item: VaultSyncItemDoc }).item;
    assert.equal(deleted.status, "deleted");
    assert.equal(deleted.encryptedBlob, "");
    assert.equal(deleted.revision, 4);
    assert.ok(deleted.deletedAt);
  });

  it("returns 410 Gone when client sync cursor is older than minValidCursor", async () => {
    const { app, syncRepo } = await createTestApp();

    const createRes = await app.inject({
      method: "POST",
      url: "/vault/items",
      headers: { "x-test-user": "user-a" },
      payload: { id: "item-exp", encryptedBlob: SAMPLE_BLOB_1 },
    });
    assert.equal(createRes.statusCode, 201);

    await syncRepo.setMinValidCursor("user-a", 10);

    const expiredRes = await app.inject({
      method: "GET",
      url: "/vault/sync?cursor=3",
      headers: { "x-test-user": "user-a" },
    });
    assert.equal(expiredRes.statusCode, 410);

    // Full resync from cursor=0 is still allowed
    const fullResync = await app.inject({
      method: "GET",
      url: "/vault/sync?cursor=0",
      headers: { "x-test-user": "user-a" },
    });
    assert.equal(fullResync.statusCode, 200);
  });

  it("enforces owner isolation (BOLA defense) across sync and item mutations", async () => {
    const { app } = await createTestApp();

    const createRes = await app.inject({
      method: "POST",
      url: "/vault/items",
      headers: { "x-test-user": "user-a" },
      payload: { id: "secret-a", encryptedBlob: SAMPLE_BLOB_1 },
    });
    assert.equal(createRes.statusCode, 201);

    const userBSync = await app.inject({
      method: "GET",
      url: "/vault/sync?cursor=0",
      headers: { "x-test-user": "user-b" },
    });
    assert.equal(userBSync.statusCode, 200);
    assert.equal((userBSync.json() as { items: VaultSyncItemDoc[] }).items.length, 0);

    const userBUpdate = await app.inject({
      method: "PUT",
      url: "/vault/items/secret-a",
      headers: { "x-test-user": "user-b" },
      payload: { encryptedBlob: SAMPLE_BLOB_2, expectedRevision: 1 },
    });
    assert.equal(userBUpdate.statusCode, 404);

    const userBTrash = await app.inject({
      method: "DELETE",
      url: "/vault/items/secret-a",
      headers: { "x-test-user": "user-b" },
      payload: { expectedRevision: 1 },
    });
    assert.equal(userBTrash.statusCode, 404);

    const userBPermanentDelete = await app.inject({
      method: "DELETE",
      url: "/vault/items/secret-a/permanent",
      headers: { "x-test-user": "user-b" },
      payload: { expectedRevision: 1 },
    });
    assert.equal(userBPermanentDelete.statusCode, 404);
  });

  it("blocks API token requests with 403 Forbidden across all vault sync endpoints", async () => {
    const { app } = await createTestApp();
    const apiTokenHeaders = {
      "x-test-user": "user-a",
      "x-test-session": "api-token:tok-99",
    };

    const responses = await Promise.all([
      app.inject({ method: "GET", url: "/vault/sync", headers: apiTokenHeaders }),
      app.inject({
        method: "POST",
        url: "/vault/items",
        headers: apiTokenHeaders,
        payload: { encryptedBlob: SAMPLE_BLOB_1 },
      }),
      app.inject({
        method: "PUT",
        url: "/vault/items/item-1",
        headers: apiTokenHeaders,
        payload: { encryptedBlob: SAMPLE_BLOB_2, expectedRevision: 1 },
      }),
      app.inject({
        method: "DELETE",
        url: "/vault/items/item-1",
        headers: apiTokenHeaders,
        payload: { expectedRevision: 1 },
      }),
      app.inject({
        method: "POST",
        url: "/vault/items/item-1/restore",
        headers: apiTokenHeaders,
        payload: { expectedRevision: 1 },
      }),
      app.inject({
        method: "DELETE",
        url: "/vault/items/item-1/permanent",
        headers: apiTokenHeaders,
        payload: { expectedRevision: 1 },
      }),
      app.inject({
        method: "POST",
        url: "/vault/rotate-dek",
        headers: apiTokenHeaders,
        payload: {
          items: [{ id: "item-1", expectedRevision: 1, encryptedBlob: SAMPLE_BLOB_2 }],
        },
      }),
    ]);

    for (const res of responses) {
      assert.equal(res.statusCode, 403);
    }
  });

  it("rejects encryptedBlob exceeding 64 KB with 400 Bad Request", async () => {
    const { app } = await createTestApp();

    const oversizedBlob = "A".repeat(MAX_VAULT_BLOB_LENGTH + 1);
    const res = await app.inject({
      method: "POST",
      url: "/vault/items",
      headers: { "x-test-user": "user-a" },
      payload: { encryptedBlob: oversizedBlob },
    });

    assert.equal(res.statusCode, 400);
  });

  it("rotates DEK in batch and returns updatedCount and latest cursor", async () => {
    const { app } = await createTestApp();

    await app.inject({
      method: "POST",
      url: "/vault/items",
      headers: { "x-test-user": "user-a" },
      payload: { id: "rot-1", encryptedBlob: SAMPLE_BLOB_1 },
    });
    await app.inject({
      method: "POST",
      url: "/vault/items",
      headers: { "x-test-user": "user-a" },
      payload: { id: "rot-2", encryptedBlob: SAMPLE_BLOB_2 },
    });

    const rotateRes = await app.inject({
      method: "POST",
      url: "/vault/rotate-dek",
      headers: { "x-test-user": "user-a" },
      payload: {
        items: [
          { id: "rot-1", expectedRevision: 1, encryptedBlob: SAMPLE_BLOB_3 },
          { id: "rot-2", expectedRevision: 1, encryptedBlob: SAMPLE_BLOB_3 },
        ],
        manifestBlob: SAMPLE_MANIFEST_2,
      },
    });

    assert.equal(rotateRes.statusCode, 200);
    const body = rotateRes.json() as { updatedCount: number; cursor: number };
    assert.equal(body.updatedCount, 2);
    assert.equal(body.cursor, 4);

    const syncRes = await app.inject({
      method: "GET",
      url: "/vault/sync?cursor=0",
      headers: { "x-test-user": "user-a" },
    });
    const syncBody = syncRes.json() as {
      items: VaultSyncItemDoc[];
      manifestBlob: string | null;
    };
    assert.equal(syncBody.manifestBlob, SAMPLE_MANIFEST_2);
    assert.equal(syncBody.items.length, 2);
    for (const item of syncBody.items) {
      assert.equal(item.revision, 2);
      assert.equal(item.encryptedBlob, SAMPLE_BLOB_3);
    }
  });

  it("cleans up all vault data and metadata on EVENTS.AUTH.USER_DELETED without affecting other users", async () => {
    const { app, db, cache, hooks } = await createTestApp();

    await app.inject({
      method: "POST",
      url: "/vault/meta/init",
      headers: { "x-test-user": "user-a" },
      payload: {
        vaultId: "vault-user-a",
        kdf: VAULT_KDF_PBKDF2_SHA512,
        kdfIterations: MIN_VAULT_KDF_ITERATIONS,
        saltBase64: "c2FsdC1iYXNlNjQtMTYtYnl0ZXMtbWlu",
        wrappedDek: "d3JhcHBlZC1kZWstYWVzLTI1Ni1nY20tY2lwaGVydGV4dA==",
        recoverySaltBase64: "cmVjb3Zlcnktc2FsdC1iYXNlNjQtMTYtYnl0ZXM=",
        recoveryWrappedDek: "cmVjb3Zlcnktd3JhcHBlZC1kZWstYWVzLTI1Ni1nY20=",
        canary: "Y2FuYXJ5LWVuY3J5cHRlZC1wYXlsb2FkLWZvci12ZXJpZmljYXRpb24=",
        hasKeyfile: false,
      },
    });
    await app.inject({
      method: "POST",
      url: "/vault/items",
      headers: { "x-test-user": "user-a" },
      payload: {
        id: "item-a",
        encryptedBlob: SAMPLE_BLOB_1,
        clientMutationId: "mut-a-1",
        manifestBlob: SAMPLE_MANIFEST_1,
      },
    });

    await app.inject({
      method: "POST",
      url: "/vault/items",
      headers: { "x-test-user": "user-b" },
      payload: {
        id: "item-b",
        encryptedBlob: SAMPLE_BLOB_2,
        clientMutationId: "mut-b-1",
      },
    });

    const settingsCol = db.collection("cms_settings");
    await settingsCol.insertMany([
      { key: "vault:user-a.autoLockMinutes", value: 15, updatedAt: new Date() },
      { key: "vault:user-a.shortcuts", value: { lock: "Alt+L" }, updatedAt: new Date() },
      { key: "vault:user-b.autoLockMinutes", value: 30, updatedAt: new Date() },
    ]);
    await Promise.all([
      cache.setJson("setting:vault:user-a.autoLockMinutes", 15, 60),
      cache.setJson("setting:vault:user-a.shortcuts", { lock: "Alt+L" }, 60),
      cache.setJson("setting:vault:user-b.autoLockMinutes", 30, 60),
    ]);

    await hooks.emit(EVENTS.AUTH.USER_DELETED, { userId: "user-a" });

    assert.equal(await db.collection("cms_vault_items").countDocuments({ ownerId: "user-a" }), 0);
    assert.equal(
      await db.collection("cms_vault_sync_state").countDocuments({ ownerId: "user-a" }),
      0,
    );
    assert.equal(
      await db.collection("cms_vault_mutations").countDocuments({ ownerId: "user-a" }),
      0,
    );
    assert.equal(await db.collection("cms_vault_meta").countDocuments({ ownerId: "user-a" }), 0);
    assert.equal(
      await settingsCol.countDocuments({
        key: { $in: ["vault:user-a.autoLockMinutes", "vault:user-a.shortcuts"] },
      }),
      0,
    );
    assert.equal(await cache.getJson("setting:vault:user-a.autoLockMinutes"), null);
    assert.equal(await cache.getJson("setting:vault:user-a.shortcuts"), null);

    // User B data remains untouched
    assert.equal(await db.collection("cms_vault_items").countDocuments({ ownerId: "user-b" }), 1);
    assert.equal(
      await db.collection("cms_vault_sync_state").countDocuments({ ownerId: "user-b" }),
      1,
    );
    assert.equal(
      await db.collection("cms_vault_mutations").countDocuments({ ownerId: "user-b" }),
      1,
    );
    assert.equal(await settingsCol.countDocuments({ key: "vault:user-b.autoLockMinutes" }), 1);
    assert.equal(await cache.getJson("setting:vault:user-b.autoLockMinutes"), 30);
  });
});
