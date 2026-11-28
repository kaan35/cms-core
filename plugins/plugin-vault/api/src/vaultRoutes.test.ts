import type { CoreServices } from "@cms/core";
import {
  ConfigService,
  decorateTestAuth,
  HookManager,
  PERMISSIONS,
  registerZodValidation,
  stubLogger,
} from "@cms/core";
import { createInMemoryDb } from "@cms/core/testing";
import Fastify from "fastify";
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { VaultMetaController } from "./controllers/vaultMetaController.js";
import { VaultSyncController } from "./controllers/vaultSyncController.js";
import { registerVaultPlugin } from "./index.js";
import { initVaultMigration } from "./migrations/202601070000_init_vault.js";
import { vaultZeroKnowledgeIndexesMigration } from "./migrations/202611240001_vault_zero_knowledge_indexes.js";
import { dropVaultV1IndexesMigration } from "./migrations/202611280001_drop_vault_v1_indexes.js";
import { VaultMetaRepository } from "./repositories/vaultMetaRepository.js";
import { VaultSyncRepository } from "./repositories/vaultSyncRepository.js";
import { registerVaultRoutes } from "./routes.js";
import { VaultMetaService } from "./services/vaultMetaService.js";
import { VaultSyncService } from "./services/vaultSyncService.js";

const SAMPLE_BLOB = "YWVzLTI1Ni1nY20tY2lwaGVydGV4dC1yYmFjLXRlc3Q=";

describe("Vault HTTP surface and storage indexes", () => {
  it("enforces RBAC on the zero-knowledge routes and exposes no server-side plaintext endpoints", async () => {
    const app = Fastify();
    registerZodValidation(app);
    const db = createInMemoryDb();
    await initVaultMigration.up(db);
    await vaultZeroKnowledgeIndexesMigration.up(db);
    const hooks = new HookManager();
    const metaController = new VaultMetaController(
      new VaultMetaService(new VaultMetaRepository(db), hooks, stubLogger),
    );
    const syncController = new VaultSyncController(
      new VaultSyncService(new VaultSyncRepository(db), hooks, stubLogger),
    );

    decorateTestAuth(app);
    registerVaultRoutes(app, metaController, syncController);
    await app.ready();

    const readWrite = `${PERMISSIONS.VAULT.READ},${PERMISSIONS.VAULT.WRITE}`;

    const unauthRes = await app.inject({ method: "GET", url: "/vault/sync" });
    assert.equal(unauthRes.statusCode, 401);

    const noPermRes = await app.inject({
      method: "GET",
      url: "/vault/sync",
      headers: { "x-test-user": "user-without-perms", "x-test-perms": "blog:read" },
    });
    assert.equal(noPermRes.statusCode, 403);

    const noWriteRes = await app.inject({
      method: "POST",
      url: "/vault/items",
      headers: { "x-test-user": "read-only-user", "x-test-perms": PERMISSIONS.VAULT.READ },
      payload: { encryptedBlob: SAMPLE_BLOB },
    });
    assert.equal(noWriteRes.statusCode, 403);

    const createRes = await app.inject({
      method: "POST",
      url: "/vault/items",
      headers: { "x-test-user": "admin-1", "x-test-perms": readWrite },
      payload: { id: "rbac-item-1", encryptedBlob: SAMPLE_BLOB },
    });
    assert.equal(createRes.statusCode, 201);

    const syncRes = await app.inject({
      method: "GET",
      url: "/vault/sync",
      headers: { "x-test-user": "admin-1", "x-test-perms": PERMISSIONS.VAULT.READ },
    });
    assert.equal(syncRes.statusCode, 200);
    const syncItems = (syncRes.json() as { items: Array<{ id: string; encryptedBlob: string }> })
      .items;
    assert.equal(syncItems.length, 1);
    assert.equal(syncItems[0]?.encryptedBlob, SAMPLE_BLOB);

    for (const [method, url, payload] of [
      ["POST", "/vault/items/rbac-item-1/reveal", undefined],
      ["GET", "/vault/export?format=csv", undefined],
      ["POST", "/vault/generate-password", { length: 20 }],
    ] as const) {
      const res = await app.inject({
        method,
        url,
        headers: { "x-test-user": "admin-1", "x-test-perms": readWrite },
        ...(payload ? { payload } : {}),
      });
      assert.equal(res.statusCode, 404, `${method} ${url} must not exist`);
    }
  });

  it("boots without any server-side vault secret", async () => {
    const app = Fastify();
    registerZodValidation(app);
    const previous = process.env["VAULT_SECRET"];
    delete process.env["VAULT_SECRET"];
    try {
      const services = {
        db: createInMemoryDb(),
        logger: stubLogger,
        hooks: new HookManager(),
        config: new ConfigService({}),
      } as unknown as CoreServices;

      await assert.doesNotReject(async () => registerVaultPlugin(app, services));
    } finally {
      if (previous !== undefined) {
        process.env["VAULT_SECRET"] = previous;
      }
    }
  });

  it("a fresh install allows the same client item id under different owners", async () => {
    const db = createInMemoryDb();
    await initVaultMigration.up(db);
    await vaultZeroKnowledgeIndexesMigration.up(db);
    await dropVaultV1IndexesMigration.up(db);
    const items = db.collection("cms_vault_items");

    await items.insertOne({ id: "shared-id", ownerId: "owner-a" });
    await items.insertOne({ id: "shared-id", ownerId: "owner-b" });

    await assert.rejects(async () => items.insertOne({ id: "shared-id", ownerId: "owner-a" }));
  });

  it("dropVaultV1IndexesMigration removes the legacy global id index and is idempotent", async () => {
    const db = createInMemoryDb();
    const items = db.collection("cms_vault_items");
    await items.createIndex({ id: 1 }, { unique: true });
    await vaultZeroKnowledgeIndexesMigration.up(db);

    await items.insertOne({ id: "shared-id", ownerId: "owner-a" });
    await assert.rejects(
      async () => items.insertOne({ id: "shared-id", ownerId: "owner-b" }),
      "legacy global unique id index must reject a second owner",
    );

    await dropVaultV1IndexesMigration.up(db);
    await items.insertOne({ id: "shared-id", ownerId: "owner-b" });

    await assert.doesNotReject(async () => dropVaultV1IndexesMigration.up(db));
    await assert.rejects(
      async () => items.insertOne({ id: "shared-id", ownerId: "owner-b" }),
      "per-owner unique index must still protect against duplicates",
    );
  });
});
