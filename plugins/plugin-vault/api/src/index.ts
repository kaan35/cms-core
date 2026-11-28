import { EVENTS, type CoreServices } from "@cms/core";
import type { FastifyInstance } from "fastify";
import { VaultController } from "./controllers/vaultController.js";
import { VaultMetaController } from "./controllers/vaultMetaController.js";
import { VaultSettingsController } from "./controllers/vaultSettingsController.js";
import { VaultSyncController } from "./controllers/vaultSyncController.js";
import { DEFAULT_VAULT_TOMBSTONE_DAYS } from "./domain/vaultSync.rules.js";
import { VaultMetaRepository } from "./repositories/vaultMetaRepository.js";
import { VaultRepository } from "./repositories/vaultRepository.js";
import { VaultSyncRepository } from "./repositories/vaultSyncRepository.js";
import { registerVaultRoutes } from "./routes.js";
import { VaultMetaService } from "./services/vaultMetaService.js";
import { VaultService } from "./services/vaultService.js";
import { VaultSyncService } from "./services/vaultSyncService.js";

export * from "./controllers/vaultController.js";
export * from "./controllers/vaultMetaController.js";
export * from "./controllers/vaultSettingsController.js";
export * from "./controllers/vaultSyncController.js";
export * from "./domain/vault.rules.js";
export * from "./domain/vaultMeta.rules.js";
export * from "./domain/vaultSettings.rules.js";
export * from "./domain/vaultSync.rules.js";
export { initVaultMigration } from "./migrations/202601070000_init_vault.js";
export { vaultZeroKnowledgeIndexesMigration } from "./migrations/202611240001_vault_zero_knowledge_indexes.js";
export * from "./repositories/vaultMetaRepository.js";
export * from "./repositories/vaultRepository.js";
export * from "./repositories/vaultSyncRepository.js";
export * from "./routes.js";
export * from "./services/vaultMetaService.js";
export * from "./services/vaultService.js";
export * from "./services/vaultSyncService.js";
export * from "./utils/vaultExportUtils.js";

export async function registerVaultPlugin(
  app: FastifyInstance,
  services: CoreServices,
): Promise<void> {
  const { db, logger, hooks, config } = services;
  const vaultSecret = config?.getOrDefault("VAULT_SECRET", "") || process.env["VAULT_SECRET"] || "";

  if (!vaultSecret || vaultSecret.length < 32) {
    throw new Error(
      "VAULT_SECRET is required and must be at least 32 characters long. Boot failed.",
    );
  }

  const repo = new VaultRepository(db);
  const service = new VaultService(repo, hooks, logger, vaultSecret);
  const controller = new VaultController(service);

  const metaRepo = new VaultMetaRepository(db);
  const metaService = new VaultMetaService(metaRepo, hooks, logger);
  const metaController = new VaultMetaController(metaService);

  const tombstoneDays =
    config?.getInt("VAULT_TOMBSTONE_DAYS", DEFAULT_VAULT_TOMBSTONE_DAYS) ??
    DEFAULT_VAULT_TOMBSTONE_DAYS;
  const syncRepo = new VaultSyncRepository(db, services.cache);
  const syncService = new VaultSyncService(syncRepo, hooks, logger, tombstoneDays);
  const syncController = new VaultSyncController(syncService);

  const settingsController = services.settings
    ? new VaultSettingsController(services.settings)
    : undefined;

  hooks.on<{ userId?: string; id?: string }>(EVENTS.AUTH.USER_DELETED, async (payload) => {
    const ownerId = payload?.userId ?? payload?.id;
    if (ownerId) {
      await syncService.deleteAllForOwner(ownerId);
    }
  });

  registerVaultRoutes(app, metaController, syncController, settingsController, controller);
}
