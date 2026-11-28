import { ConflictError, NotFoundError, type IHookManager, type ILogger } from "@cms/core";
import { randomUUID } from "node:crypto";
import {
  VAULT_META_EVENTS,
  validateInitVaultMeta,
  validateUpdateVaultMeta,
  type InitVaultMetaInput,
  type UpdateVaultMetaInput,
  type VaultMetaDoc,
} from "../domain/vaultMeta.rules.js";
import type { VaultMetaRepository } from "../repositories/vaultMetaRepository.js";

export class VaultMetaService {
  private readonly repo: VaultMetaRepository;
  private readonly hooks: IHookManager;
  private readonly logger: ILogger;

  constructor(repo: VaultMetaRepository, hooks: IHookManager, logger: ILogger) {
    this.repo = repo;
    this.hooks = hooks;
    this.logger = logger;
  }

  async getMeta(ownerId: string): Promise<VaultMetaDoc | null> {
    return this.repo.findByOwnerId(ownerId);
  }

  async initMeta(ownerId: string, input: InitVaultMetaInput): Promise<VaultMetaDoc> {
    const validated = validateInitVaultMeta(input);
    const existing = await this.repo.findByOwnerId(ownerId);
    if (existing) {
      throw new ConflictError("Vault is already initialized for this user");
    }

    const now = new Date();
    const doc: VaultMetaDoc = {
      id: randomUUID(),
      ownerId,
      vaultId: validated.vaultId,
      kdf: validated.kdf,
      kdfIterations: validated.kdfIterations,
      saltBase64: validated.saltBase64,
      wrappedDek: validated.wrappedDek,
      recoverySaltBase64: validated.recoverySaltBase64,
      recoveryWrappedDek: validated.recoveryWrappedDek,
      canary: validated.canary,
      hasKeyfile: validated.hasKeyfile,
      ...(validated.keyfileFingerprint !== undefined
        ? { keyfileFingerprint: validated.keyfileFingerprint }
        : {}),
      schemaVersion: validated.schemaVersion,
      metaRevision: 1,
      createdAt: now,
      updatedAt: now,
    };

    const created = await this.repo.create(doc);
    this.logger.info("Vault metadata initialized", {
      ownerId,
      vaultId: created.vaultId,
    });
    await this.hooks.emit(VAULT_META_EVENTS.INITIALIZED, {
      ownerId,
      actorId: ownerId,
      actorType: "user",
      vaultId: created.vaultId,
    });

    return created;
  }

  async updateMeta(ownerId: string, input: UpdateVaultMetaInput): Promise<VaultMetaDoc> {
    const validated = validateUpdateVaultMeta(input);
    const existing = await this.repo.findByOwnerId(ownerId);
    if (!existing) {
      throw new NotFoundError("Vault metadata not found for this user");
    }

    if (existing.metaRevision !== validated.expectedMetaRevision) {
      throw new ConflictError(
        "Vault metadata was updated on another device. Reload and try again.",
      );
    }

    const patch: Partial<VaultMetaDoc> = {
      kdf: validated.kdf,
      kdfIterations: validated.kdfIterations,
      saltBase64: validated.saltBase64,
      wrappedDek: validated.wrappedDek,
      hasKeyfile: validated.hasKeyfile,
      metaRevision: existing.metaRevision + 1,
      updatedAt: new Date(),
    };

    const unsetFields: string[] = [];

    if (validated.hasKeyfile === false) {
      unsetFields.push("keyfileFingerprint");
    } else if (validated.keyfileFingerprint === null) {
      unsetFields.push("keyfileFingerprint");
    } else if (validated.keyfileFingerprint !== undefined) {
      patch.keyfileFingerprint = validated.keyfileFingerprint;
    }
    if (validated.canary !== undefined) {
      patch.canary = validated.canary;
    }
    if (validated.recoverySaltBase64 !== undefined) {
      patch.recoverySaltBase64 = validated.recoverySaltBase64;
    }
    if (validated.recoveryWrappedDek !== undefined) {
      patch.recoveryWrappedDek = validated.recoveryWrappedDek;
    }

    const updated = await this.repo.updateByOwnerId(ownerId, patch, {
      expectedMetaRevision: validated.expectedMetaRevision,
      ...(unsetFields.length > 0 ? { unsetFields } : {}),
    });
    if (!updated) {
      const latest = await this.repo.findByOwnerId(ownerId);
      if (latest) {
        throw new ConflictError(
          "Vault metadata was updated on another device. Reload and try again.",
        );
      }
      throw new NotFoundError("Vault metadata not found for this user");
    }

    this.logger.info("Vault metadata updated", {
      ownerId,
      vaultId: updated.vaultId,
      metaRevision: updated.metaRevision,
    });
    await this.hooks.emit(VAULT_META_EVENTS.UPDATED, {
      ownerId,
      actorId: ownerId,
      actorType: "user",
      vaultId: updated.vaultId,
      metaRevision: updated.metaRevision,
    });

    return updated;
  }
}
