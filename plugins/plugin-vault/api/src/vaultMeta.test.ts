import type { CoreServices } from "@cms/core";
import {
  ConfigService,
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
import {
  MIN_VAULT_KDF_ITERATIONS,
  VAULT_KDF_PBKDF2_SHA512,
  VAULT_META_EVENTS,
  type InitVaultMetaInput,
  type UpdateVaultMetaInput,
} from "./domain/vaultMeta.rules.js";
import { registerVaultPlugin } from "./index.js";
import { initVaultMigration } from "./migrations/202601070000_init_vault.js";
import { vaultZeroKnowledgeIndexesMigration } from "./migrations/202611240001_vault_zero_knowledge_indexes.js";

const TEST_VAULT_SECRET = "test-vault-secret-key-32-chars-long-min";

function createValidInitPayload(overrides: Partial<InitVaultMetaInput> = {}): InitVaultMetaInput {
  return {
    vaultId: "vault-user-a-001",
    kdf: VAULT_KDF_PBKDF2_SHA512,
    kdfIterations: MIN_VAULT_KDF_ITERATIONS,
    saltBase64: "c2FsdC1iYXNlNjQtMTYtYnl0ZXMtbWlu",
    wrappedDek: "d3JhcHBlZC1kZWstYWVzLTI1Ni1nY20tY2lwaGVydGV4dA==",
    recoverySaltBase64: "cmVjb3Zlcnktc2FsdC1iYXNlNjQtMTYtYnl0ZXM=",
    recoveryWrappedDek: "cmVjb3Zlcnktd3JhcHBlZC1kZWstYWVzLTI1Ni1nY20=",
    canary: "Y2FuYXJ5LWVuY3J5cHRlZC1wYXlsb2FkLWZvci12ZXJpZmljYXRpb24=",
    hasKeyfile: false,
    schemaVersion: 1,
    ...overrides,
  };
}

function createValidUpdatePayload(
  overrides: Partial<UpdateVaultMetaInput> = {},
): UpdateVaultMetaInput {
  return {
    expectedMetaRevision: 1,
    kdf: VAULT_KDF_PBKDF2_SHA512,
    kdfIterations: 750_000,
    saltBase64: "bmV3LXNhbHQtYmFzZTY0LTE2LWJ5dGVzLW1pbg==",
    wrappedDek: "bmV3LXdyYXBwZWQtZGVrLWFlcy0yNTYtZ2NtLWNpcGhlcnRleHQ=",
    hasKeyfile: true,
    keyfileFingerprint: "sha256:abcdef0123456789",
    ...overrides,
  };
}

async function createTestApp(): Promise<{
  app: FastifyInstance;
  hooks: HookManager;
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

  return { app, hooks };
}

describe("Vault Zero-Knowledge Meta API", () => {
  it("returns initialized: false before vault metadata is initialized", async () => {
    const { app } = await createTestApp();

    const res = await app.inject({
      method: "GET",
      url: "/vault/meta",
      headers: {
        "x-test-user": "user-a",
      },
    });

    assert.equal(res.statusCode, 200);
    assert.deepEqual(res.json(), { initialized: false });
  });

  it("initializes vault metadata with metaRevision 1 and rejects duplicate initialization with 409", async () => {
    const { app, hooks } = await createTestApp();
    let initializedPayload: Record<string, unknown> | undefined;

    hooks.on(VAULT_META_EVENTS.INITIALIZED, async (payload) => {
      initializedPayload = payload as Record<string, unknown>;
    });

    const payload = createValidInitPayload();
    const createRes = await app.inject({
      method: "POST",
      url: "/vault/meta/init",
      headers: {
        "x-test-user": "user-a",
      },
      payload,
    });

    assert.equal(createRes.statusCode, 201);
    const body = createRes.json() as {
      initialized: boolean;
      meta: {
        ownerId: string;
        vaultId: string;
        metaRevision: number;
        kdf: string;
        kdfIterations: number;
      };
    };
    assert.equal(body.initialized, true);
    assert.equal(body.meta.ownerId, "user-a");
    assert.equal(body.meta.vaultId, payload.vaultId);
    assert.equal(body.meta.metaRevision, 1);
    assert.equal(body.meta.kdf, VAULT_KDF_PBKDF2_SHA512);
    assert.equal(body.meta.kdfIterations, MIN_VAULT_KDF_ITERATIONS);

    assert.ok(initializedPayload);
    assert.equal(initializedPayload["ownerId"], "user-a");
    assert.equal(initializedPayload["vaultId"], payload.vaultId);
    assert.equal(initializedPayload["wrappedDek"], undefined);

    const dupRes = await app.inject({
      method: "POST",
      url: "/vault/meta/init",
      headers: {
        "x-test-user": "user-a",
      },
      payload: createValidInitPayload({ vaultId: "vault-user-a-002" }),
    });

    assert.equal(dupRes.statusCode, 409);
  });

  it("rejects kdfIterations below 600,000 with 400 Bad Request", async () => {
    const { app } = await createTestApp();

    const res = await app.inject({
      method: "POST",
      url: "/vault/meta/init",
      headers: {
        "x-test-user": "user-a",
      },
      payload: createValidInitPayload({ kdfIterations: 599_999 }),
    });

    assert.equal(res.statusCode, 400);
  });

  it("enforces owner isolation so User B cannot read or overwrite User A vault metadata", async () => {
    const { app } = await createTestApp();

    const initRes = await app.inject({
      method: "POST",
      url: "/vault/meta/init",
      headers: {
        "x-test-user": "user-a",
      },
      payload: createValidInitPayload(),
    });
    assert.equal(initRes.statusCode, 201);

    const userBGetRes = await app.inject({
      method: "GET",
      url: "/vault/meta",
      headers: {
        "x-test-user": "user-b",
      },
    });
    assert.equal(userBGetRes.statusCode, 200);
    assert.deepEqual(userBGetRes.json(), { initialized: false });

    const userBPutRes = await app.inject({
      method: "PUT",
      url: "/vault/meta",
      headers: {
        "x-test-user": "user-b",
      },
      payload: createValidUpdatePayload({ expectedMetaRevision: 1 }),
    });
    assert.equal(userBPutRes.statusCode, 404);

    const userAGetRes = await app.inject({
      method: "GET",
      url: "/vault/meta",
      headers: {
        "x-test-user": "user-a",
      },
    });
    assert.equal(userAGetRes.statusCode, 200);
    const userABody = userAGetRes.json() as {
      initialized: boolean;
      meta: { metaRevision: number; wrappedDek: string };
    };
    assert.equal(userABody.initialized, true);
    assert.equal(userABody.meta.metaRevision, 1);
    assert.equal(userABody.meta.wrappedDek, createValidInitPayload().wrappedDek);
  });

  it("blocks API token requests across GET, POST init, and PUT meta with 403 Forbidden", async () => {
    const { app } = await createTestApp();
    const apiTokenHeaders = {
      "x-test-user": "user-a",
      "x-test-session": "api-token:tok-1",
    };

    const getRes = await app.inject({
      method: "GET",
      url: "/vault/meta",
      headers: apiTokenHeaders,
    });
    assert.equal(getRes.statusCode, 403);

    const initRes = await app.inject({
      method: "POST",
      url: "/vault/meta/init",
      headers: apiTokenHeaders,
      payload: createValidInitPayload(),
    });
    assert.equal(initRes.statusCode, 403);

    const putRes = await app.inject({
      method: "PUT",
      url: "/vault/meta",
      headers: apiTokenHeaders,
      payload: createValidUpdatePayload(),
    });
    assert.equal(putRes.statusCode, 403);
  });

  it("enforces optimistic concurrency on PUT /vault/meta and rejects stale metaRevision with 409", async () => {
    const { app } = await createTestApp();

    const initRes = await app.inject({
      method: "POST",
      url: "/vault/meta/init",
      headers: {
        "x-test-user": "user-a",
      },
      payload: createValidInitPayload(),
    });
    assert.equal(initRes.statusCode, 201);

    const updateRes = await app.inject({
      method: "PUT",
      url: "/vault/meta",
      headers: {
        "x-test-user": "user-a",
      },
      payload: createValidUpdatePayload({ expectedMetaRevision: 1 }),
    });
    assert.equal(updateRes.statusCode, 200);
    const updatedBody = updateRes.json() as {
      initialized: boolean;
      meta: {
        metaRevision: number;
        kdfIterations: number;
        hasKeyfile: boolean;
        keyfileFingerprint?: string;
      };
    };
    assert.equal(updatedBody.initialized, true);
    assert.equal(updatedBody.meta.metaRevision, 2);
    assert.equal(updatedBody.meta.kdfIterations, 750_000);
    assert.equal(updatedBody.meta.hasKeyfile, true);
    assert.equal(updatedBody.meta.keyfileFingerprint, "sha256:abcdef0123456789");

    const staleUpdateRes = await app.inject({
      method: "PUT",
      url: "/vault/meta",
      headers: {
        "x-test-user": "user-a",
      },
      payload: createValidUpdatePayload({ expectedMetaRevision: 1 }),
    });
    assert.equal(staleUpdateRes.statusCode, 409);
  });
});
