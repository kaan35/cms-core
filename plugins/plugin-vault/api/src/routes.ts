import { PERMISSIONS } from "@cms/core";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import type { VaultController } from "./controllers/vaultController.js";
import type { VaultMetaController } from "./controllers/vaultMetaController.js";
import type { VaultSettingsController } from "./controllers/vaultSettingsController.js";
import type { VaultSyncController } from "./controllers/vaultSyncController.js";
import {
  GeneratePasswordSchema,
  VaultPasswordResponseSchema,
  type GeneratePasswordInput,
} from "./domain/vault.rules.js";
import {
  InitVaultMetaSchema,
  UpdateVaultMetaSchema,
  VaultMetaResponseSchema,
  type InitVaultMetaInput,
  type UpdateVaultMetaInput,
} from "./domain/vaultMeta.rules.js";
import {
  UpdateVaultSettingsSchema,
  VaultSettingsResponseSchema,
  type UpdateVaultSettingsInput,
} from "./domain/vaultSettings.rules.js";
import {
  CreateVaultSyncItemSchema,
  RestoreVaultItemSchema,
  RotateDekBatchSchema,
  TrashOrDeleteVaultItemSchema,
  UpdateVaultSyncItemSchema,
  VaultConflictResponseSchema,
  VaultRotateDekResponseSchema,
  VaultSyncItemIdParamSchema,
  VaultSyncItemResponseSchema,
  VaultSyncQuerySchema,
  VaultSyncResponseSchema,
  type CreateVaultSyncItemInput,
  type RestoreVaultItemInput,
  type RotateDekBatchInput,
  type TrashOrDeleteVaultItemInput,
  type UpdateVaultSyncItemInput,
  type VaultSyncItemIdParam,
  type VaultSyncQuery,
} from "./domain/vaultSync.rules.js";

export function registerVaultRoutes(
  app: FastifyInstance,
  metaController: VaultMetaController,
  syncController: VaultSyncController,
  settingsController?: VaultSettingsController,
  controller?: VaultController,
): void {
  const authenticate = (req: FastifyRequest, reply: FastifyReply) =>
    typeof app.authenticate === "function" ? app.authenticate(req, reply) : Promise.resolve();
  const verifyCsrf = (req: FastifyRequest, reply: FastifyReply) =>
    typeof app.verifyCsrf === "function" ? app.verifyCsrf(req, reply) : Promise.resolve();
  const checkPermission = (permission: string) => (req: FastifyRequest, reply: FastifyReply) =>
    typeof app.checkPermission === "function"
      ? app.checkPermission(permission)(req, reply)
      : Promise.resolve();

  const sensitiveRateLimit = { max: 30, timeWindow: "1 minute" };
  const standardRateLimit = { max: 120, timeWindow: "1 minute" };

  // Zero-knowledge vault metadata
  app.get(
    "/vault/meta",
    {
      config: { rateLimit: sensitiveRateLimit },
      schema: {
        tags: ["Vault"],
        summary: "Get zero-knowledge vault metadata for the authenticated user",
        security: [{ cookieAuth: [] }],
        response: { 200: VaultMetaResponseSchema },
      },
      preHandler: [authenticate, checkPermission(PERMISSIONS.VAULT.READ)],
    },
    metaController.getMeta.bind(metaController),
  );

  app.post<{ Body: InitVaultMetaInput }>(
    "/vault/meta/init",
    {
      config: { rateLimit: sensitiveRateLimit },
      schema: {
        tags: ["Vault"],
        summary: "Initialize zero-knowledge vault metadata for the authenticated user",
        security: [{ cookieAuth: [] }, { csrfToken: [] }],
        body: InitVaultMetaSchema,
        response: { 201: VaultMetaResponseSchema },
      },
      preHandler: [authenticate, verifyCsrf, checkPermission(PERMISSIONS.VAULT.WRITE)],
    },
    metaController.initMeta.bind(metaController),
  );

  app.put<{ Body: UpdateVaultMetaInput }>(
    "/vault/meta",
    {
      config: { rateLimit: sensitiveRateLimit },
      schema: {
        tags: ["Vault"],
        summary: "Update zero-knowledge vault metadata with optimistic concurrency control",
        security: [{ cookieAuth: [] }, { csrfToken: [] }],
        body: UpdateVaultMetaSchema,
        response: { 200: VaultMetaResponseSchema },
      },
      preHandler: [authenticate, verifyCsrf, checkPermission(PERMISSIONS.VAULT.WRITE)],
    },
    metaController.updateMeta.bind(metaController),
  );

  // Zero-knowledge encrypted item sync & mutations
  app.get<{ Querystring: VaultSyncQuery }>(
    "/vault/sync",
    {
      config: { rateLimit: standardRateLimit },
      schema: {
        tags: ["Vault"],
        summary: "Cursor-based delta sync for zero-knowledge encrypted vault items",
        security: [{ cookieAuth: [] }],
        querystring: VaultSyncQuerySchema,
        response: { 200: VaultSyncResponseSchema },
      },
      preHandler: [authenticate, checkPermission(PERMISSIONS.VAULT.READ)],
    },
    syncController.sync.bind(syncController),
  );

  app.post<{ Body: CreateVaultSyncItemInput }>(
    "/vault/items",
    {
      config: { rateLimit: standardRateLimit },
      schema: {
        tags: ["Vault"],
        summary: "Create a zero-knowledge encrypted vault item",
        security: [{ cookieAuth: [] }, { csrfToken: [] }],
        body: CreateVaultSyncItemSchema,
        response: { 201: VaultSyncItemResponseSchema },
      },
      preHandler: [authenticate, verifyCsrf, checkPermission(PERMISSIONS.VAULT.WRITE)],
    },
    syncController.createItem.bind(syncController),
  );

  app.put<{ Params: VaultSyncItemIdParam; Body: UpdateVaultSyncItemInput }>(
    "/vault/items/:id",
    {
      config: { rateLimit: standardRateLimit },
      schema: {
        tags: ["Vault"],
        summary: "Update a zero-knowledge encrypted vault item with optimistic concurrency",
        security: [{ cookieAuth: [] }, { csrfToken: [] }],
        params: VaultSyncItemIdParamSchema,
        body: UpdateVaultSyncItemSchema,
        response: {
          200: VaultSyncItemResponseSchema,
          409: VaultConflictResponseSchema,
        },
      },
      preHandler: [authenticate, verifyCsrf, checkPermission(PERMISSIONS.VAULT.WRITE)],
    },
    syncController.updateItem.bind(syncController),
  );

  app.delete<{ Params: VaultSyncItemIdParam; Body: TrashOrDeleteVaultItemInput }>(
    "/vault/items/:id",
    {
      config: { rateLimit: standardRateLimit },
      schema: {
        tags: ["Vault"],
        summary: "Move a zero-knowledge encrypted vault item to trash",
        security: [{ cookieAuth: [] }, { csrfToken: [] }],
        params: VaultSyncItemIdParamSchema,
        body: TrashOrDeleteVaultItemSchema,
        response: {
          200: VaultSyncItemResponseSchema,
          409: VaultConflictResponseSchema,
        },
      },
      preHandler: [authenticate, verifyCsrf, checkPermission(PERMISSIONS.VAULT.WRITE)],
    },
    syncController.trashItem.bind(syncController),
  );

  app.post<{ Params: VaultSyncItemIdParam; Body: RestoreVaultItemInput }>(
    "/vault/items/:id/restore",
    {
      config: { rateLimit: standardRateLimit },
      schema: {
        tags: ["Vault"],
        summary: "Restore a trashed zero-knowledge encrypted vault item",
        security: [{ cookieAuth: [] }, { csrfToken: [] }],
        params: VaultSyncItemIdParamSchema,
        body: RestoreVaultItemSchema,
        response: {
          200: VaultSyncItemResponseSchema,
          409: VaultConflictResponseSchema,
        },
      },
      preHandler: [authenticate, verifyCsrf, checkPermission(PERMISSIONS.VAULT.WRITE)],
    },
    syncController.restoreItem.bind(syncController),
  );

  app.delete<{ Params: VaultSyncItemIdParam; Body: TrashOrDeleteVaultItemInput }>(
    "/vault/items/:id/permanent",
    {
      config: { rateLimit: standardRateLimit },
      schema: {
        tags: ["Vault"],
        summary: "Permanently delete a zero-knowledge vault item and leave a tombstone",
        security: [{ cookieAuth: [] }, { csrfToken: [] }],
        params: VaultSyncItemIdParamSchema,
        body: TrashOrDeleteVaultItemSchema,
        response: {
          200: VaultSyncItemResponseSchema,
          409: VaultConflictResponseSchema,
        },
      },
      preHandler: [authenticate, verifyCsrf, checkPermission(PERMISSIONS.VAULT.WRITE)],
    },
    syncController.permanentlyDeleteItem.bind(syncController),
  );

  app.post<{ Body: RotateDekBatchInput }>(
    "/vault/rotate-dek",
    {
      config: { rateLimit: sensitiveRateLimit },
      schema: {
        tags: ["Vault"],
        summary: "Batch re-encrypt zero-knowledge vault items during DEK rotation",
        security: [{ cookieAuth: [] }, { csrfToken: [] }],
        body: RotateDekBatchSchema,
        response: {
          200: VaultRotateDekResponseSchema,
          409: VaultConflictResponseSchema,
        },
      },
      preHandler: [authenticate, verifyCsrf, checkPermission(PERMISSIONS.VAULT.WRITE)],
    },
    syncController.rotateDekBatch.bind(syncController),
  );

  if (settingsController) {
    app.get(
      "/vault/settings",
      {
        config: { rateLimit: standardRateLimit },
        schema: {
          tags: ["Vault"],
          summary: "Get zero-knowledge vault settings",
          security: [{ cookieAuth: [] }],
          response: { 200: VaultSettingsResponseSchema },
        },
        preHandler: [authenticate, checkPermission(PERMISSIONS.VAULT.READ)],
      },
      settingsController.getSettings.bind(settingsController),
    );

    app.put<{ Body: UpdateVaultSettingsInput }>(
      "/vault/settings",
      {
        config: { rateLimit: standardRateLimit },
        schema: {
          tags: ["Vault"],
          summary: "Update zero-knowledge vault settings",
          security: [{ cookieAuth: [] }, { csrfToken: [] }],
          body: UpdateVaultSettingsSchema,
          response: { 200: VaultSettingsResponseSchema },
        },
        preHandler: [authenticate, verifyCsrf, checkPermission(PERMISSIONS.VAULT.WRITE)],
      },
      settingsController.updateSettings.bind(settingsController),
    );
  }

  if (controller) {
    app.post<{ Body: GeneratePasswordInput }>(
      "/vault/generate-password",
      {
        config: { rateLimit: standardRateLimit },
        schema: {
          tags: ["Vault"],
          summary: "Generate a cryptographically secure random password",
          security: [{ cookieAuth: [] }, { csrfToken: [] }],
          body: GeneratePasswordSchema,
          response: { 200: VaultPasswordResponseSchema },
        },
        preHandler: [authenticate, verifyCsrf, checkPermission(PERMISSIONS.VAULT.READ)],
      },
      controller.generatePassword.bind(controller),
    );
  }
}
