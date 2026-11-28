import type { CoreServices } from "@cms/core";
import {
  ConfigService,
  ForbiddenError,
  HookManager,
  PERMISSIONS,
  SettingsService,
  UnauthorizedError,
  registerZodValidation,
  stubLogger,
} from "@cms/core";
import { createInMemoryCache, createInMemoryDb } from "@cms/core/testing";
import Fastify, { type FastifyInstance, type FastifyRequest } from "fastify";
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  DEFAULT_VAULT_AUTO_LOCK_MINUTES,
  DEFAULT_VAULT_CLIPBOARD_CLEAR_SECONDS,
  DEFAULT_VAULT_LOCK_ON_REFRESH,
  DEFAULT_VAULT_LOCK_ON_ROUTE_LEAVE,
  DEFAULT_VAULT_LOCK_ON_TAB_HIDE,
  DEFAULT_VAULT_LOCK_ON_WINDOW_BLUR,
  DEFAULT_VAULT_SHORTCUTS,
  type VaultSettingsResponse,
} from "./domain/vaultSettings.rules.js";
import { registerVaultPlugin } from "./index.js";
import { initVaultMigration } from "./migrations/202601070000_init_vault.js";

const TEST_VAULT_SECRET = "test-vault-secret-key-32-chars-long-min";

async function createTestApp(): Promise<{
  app: FastifyInstance;
}> {
  const db = createInMemoryDb();
  const cache = createInMemoryCache();
  await initVaultMigration.up(db);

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
    CACHE_SETTINGS_TTL_SECONDS: "60",
  });

  const settings = new SettingsService(db, stubLogger, cache, config);

  const services = {
    db,
    cache,
    logger: stubLogger,
    hooks,
    config,
    settings,
  } as unknown as CoreServices;

  await registerVaultPlugin(app, services);
  await app.ready();

  return { app };
}

describe("Vault Settings API", () => {
  it("returns default vault settings when none have been saved", async () => {
    const { app } = await createTestApp();

    const res = await app.inject({
      method: "GET",
      url: "/vault/settings",
      headers: {
        "x-test-user": "user-a",
      },
    });

    assert.equal(res.statusCode, 200);
    assert.equal(DEFAULT_VAULT_LOCK_ON_ROUTE_LEAVE, false);
    assert.equal(DEFAULT_VAULT_LOCK_ON_WINDOW_BLUR, false);
    assert.equal(DEFAULT_VAULT_LOCK_ON_REFRESH, true);
    assert.deepEqual(res.json(), {
      settings: {
        autoLockMinutes: DEFAULT_VAULT_AUTO_LOCK_MINUTES,
        clipboardClearSeconds: DEFAULT_VAULT_CLIPBOARD_CLEAR_SECONDS,
        lockOnTabHide: DEFAULT_VAULT_LOCK_ON_TAB_HIDE,
        lockOnRouteLeave: DEFAULT_VAULT_LOCK_ON_ROUTE_LEAVE,
        lockOnWindowBlur: DEFAULT_VAULT_LOCK_ON_WINDOW_BLUR,
        lockOnRefresh: DEFAULT_VAULT_LOCK_ON_REFRESH,
        shortcuts: DEFAULT_VAULT_SHORTCUTS,
      },
    });
  });

  it("updates vault settings via PUT and persists values on subsequent GET", async () => {
    const { app } = await createTestApp();

    const putRes = await app.inject({
      method: "PUT",
      url: "/vault/settings",
      headers: {
        "x-test-user": "user-a",
      },
      payload: {
        autoLockMinutes: 15,
        clipboardClearSeconds: 60,
        lockOnTabHide: false,
        lockOnRouteLeave: true,
        lockOnWindowBlur: true,
        lockOnRefresh: false,
      },
    });

    assert.equal(putRes.statusCode, 200);
    const putBody = putRes.json() as VaultSettingsResponse;
    assert.deepEqual(putBody, {
      settings: {
        autoLockMinutes: 15,
        clipboardClearSeconds: 60,
        lockOnTabHide: false,
        lockOnRouteLeave: true,
        lockOnWindowBlur: true,
        lockOnRefresh: false,
        shortcuts: DEFAULT_VAULT_SHORTCUTS,
      },
    });

    const partialPutRes = await app.inject({
      method: "PUT",
      url: "/vault/settings",
      headers: {
        "x-test-user": "user-a",
      },
      payload: {
        autoLockMinutes: 30,
      },
    });

    assert.equal(partialPutRes.statusCode, 200);

    const getRes = await app.inject({
      method: "GET",
      url: "/vault/settings",
      headers: {
        "x-test-user": "user-a",
      },
    });

    assert.equal(getRes.statusCode, 200);
    assert.deepEqual(getRes.json(), {
      settings: {
        autoLockMinutes: 30,
        clipboardClearSeconds: 60,
        lockOnTabHide: false,
        lockOnRouteLeave: true,
        lockOnWindowBlur: true,
        lockOnRefresh: false,
        shortcuts: DEFAULT_VAULT_SHORTCUTS,
      },
    });
  });

  it("merges partial shortcut updates while preserving remaining defaults", async () => {
    const { app } = await createTestApp();

    const putRes = await app.inject({
      method: "PUT",
      url: "/vault/settings",
      headers: {
        "x-test-user": "user-a",
      },
      payload: {
        shortcuts: {
          lock: "Alt+L",
        },
      },
    });

    assert.equal(putRes.statusCode, 200);
    assert.deepEqual(putRes.json(), {
      settings: {
        autoLockMinutes: DEFAULT_VAULT_AUTO_LOCK_MINUTES,
        clipboardClearSeconds: DEFAULT_VAULT_CLIPBOARD_CLEAR_SECONDS,
        lockOnTabHide: DEFAULT_VAULT_LOCK_ON_TAB_HIDE,
        lockOnRouteLeave: DEFAULT_VAULT_LOCK_ON_ROUTE_LEAVE,
        lockOnWindowBlur: DEFAULT_VAULT_LOCK_ON_WINDOW_BLUR,
        lockOnRefresh: DEFAULT_VAULT_LOCK_ON_REFRESH,
        shortcuts: {
          ...DEFAULT_VAULT_SHORTCUTS,
          lock: "Alt+L",
        },
      },
    });

    const getRes = await app.inject({
      method: "GET",
      url: "/vault/settings",
      headers: {
        "x-test-user": "user-a",
      },
    });

    assert.equal(getRes.statusCode, 200);
    assert.deepEqual(getRes.json(), {
      settings: {
        autoLockMinutes: DEFAULT_VAULT_AUTO_LOCK_MINUTES,
        clipboardClearSeconds: DEFAULT_VAULT_CLIPBOARD_CLEAR_SECONDS,
        lockOnTabHide: DEFAULT_VAULT_LOCK_ON_TAB_HIDE,
        lockOnRouteLeave: DEFAULT_VAULT_LOCK_ON_ROUTE_LEAVE,
        lockOnWindowBlur: DEFAULT_VAULT_LOCK_ON_WINDOW_BLUR,
        lockOnRefresh: DEFAULT_VAULT_LOCK_ON_REFRESH,
        shortcuts: {
          ...DEFAULT_VAULT_SHORTCUTS,
          lock: "Alt+L",
        },
      },
    });
  });

  it("rejects out-of-range settings with 400 Bad Request", async () => {
    const { app } = await createTestApp();

    const invalidPayloads = [
      { autoLockMinutes: 0 },
      { autoLockMinutes: 121 },
      { clipboardClearSeconds: 9 },
      { clipboardClearSeconds: 301 },
      { shortcuts: { lock: "   " } },
      { shortcuts: { lock: "A".repeat(33) } },
    ];

    for (const payload of invalidPayloads) {
      const res = await app.inject({
        method: "PUT",
        url: "/vault/settings",
        headers: {
          "x-test-user": "user-a",
        },
        payload,
      });

      assert.equal(res.statusCode, 400);
    }
  });

  it("blocks API token requests on GET and PUT with 403 Forbidden", async () => {
    const { app } = await createTestApp();
    const apiTokenHeaders = {
      "x-test-user": "user-a",
      "x-test-session": "api-token:tok-1",
    };

    const getRes = await app.inject({
      method: "GET",
      url: "/vault/settings",
      headers: apiTokenHeaders,
    });
    assert.equal(getRes.statusCode, 403);

    const putRes = await app.inject({
      method: "PUT",
      url: "/vault/settings",
      headers: apiTokenHeaders,
      payload: { autoLockMinutes: 10 },
    });
    assert.equal(putRes.statusCode, 403);
  });

  it("isolates vault settings per owner so updates by one user do not affect another", async () => {
    const { app } = await createTestApp();

    const updateUserA = await app.inject({
      method: "PUT",
      url: "/vault/settings",
      headers: {
        "x-test-user": "user-a",
      },
      payload: {
        autoLockMinutes: 15,
        lockOnRouteLeave: true,
        lockOnWindowBlur: true,
        lockOnRefresh: false,
        shortcuts: {
          lock: "Alt+L",
        },
      },
    });
    assert.equal(updateUserA.statusCode, 200);

    const getUserB = await app.inject({
      method: "GET",
      url: "/vault/settings",
      headers: {
        "x-test-user": "user-b",
      },
    });
    assert.equal(getUserB.statusCode, 200);
    assert.deepEqual(getUserB.json(), {
      settings: {
        autoLockMinutes: DEFAULT_VAULT_AUTO_LOCK_MINUTES,
        clipboardClearSeconds: DEFAULT_VAULT_CLIPBOARD_CLEAR_SECONDS,
        lockOnTabHide: DEFAULT_VAULT_LOCK_ON_TAB_HIDE,
        lockOnRouteLeave: DEFAULT_VAULT_LOCK_ON_ROUTE_LEAVE,
        lockOnWindowBlur: DEFAULT_VAULT_LOCK_ON_WINDOW_BLUR,
        lockOnRefresh: DEFAULT_VAULT_LOCK_ON_REFRESH,
        shortcuts: DEFAULT_VAULT_SHORTCUTS,
      },
    });

    const getUserA = await app.inject({
      method: "GET",
      url: "/vault/settings",
      headers: {
        "x-test-user": "user-a",
      },
    });
    assert.equal(getUserA.statusCode, 200);
    assert.deepEqual(getUserA.json(), {
      settings: {
        autoLockMinutes: 15,
        clipboardClearSeconds: DEFAULT_VAULT_CLIPBOARD_CLEAR_SECONDS,
        lockOnTabHide: DEFAULT_VAULT_LOCK_ON_TAB_HIDE,
        lockOnRouteLeave: true,
        lockOnWindowBlur: true,
        lockOnRefresh: false,
        shortcuts: {
          ...DEFAULT_VAULT_SHORTCUTS,
          lock: "Alt+L",
        },
      },
    });
  });

  it("rejects unauthenticated requests with 401 Unauthorized", async () => {
    const { app } = await createTestApp();

    const res = await app.inject({
      method: "GET",
      url: "/vault/settings",
    });
    assert.equal(res.statusCode, 401);
  });
});
