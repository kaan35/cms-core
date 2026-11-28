import { AppError, ConflictError, NotFoundError, type IHookManager, type ILogger } from "@cms/core";
import { randomUUID } from "node:crypto";
import {
  DEFAULT_VAULT_TOMBSTONE_DAYS,
  VAULT_SYNC_EVENTS,
  validateCreateVaultSyncItem,
  validateRestoreVaultItem,
  validateRotateDekBatch,
  validateTrashOrDeleteVaultItem,
  validateUpdateVaultSyncItem,
  type CreateVaultSyncItemInput,
  type RestoreVaultItemInput,
  type RotateDekBatchInput,
  type TrashOrDeleteVaultItemInput,
  type UpdateVaultSyncItemInput,
  type VaultSyncItemDoc,
} from "../domain/vaultSync.rules.js";
import type { VaultSyncRepository } from "../repositories/vaultSyncRepository.js";

export class VaultCursorExpiredError extends AppError {
  readonly statusCode = 410;
  readonly code = "CURSOR_EXPIRED";
}

export class VaultRevisionConflictError extends ConflictError {
  readonly currentItem: VaultSyncItemDoc;

  constructor(message: string, currentItem: VaultSyncItemDoc) {
    super(message);
    this.currentItem = currentItem;
  }
}

export interface VaultSyncResult {
  items: VaultSyncItemDoc[];
  cursor: number;
  latestCursor: number;
  hasMore: boolean;
  manifestBlob: string | null;
  serverTime: string;
}

export interface VaultRotateDekResult {
  updatedCount: number;
  cursor: number;
}

export class VaultSyncService {
  private readonly repo: VaultSyncRepository;
  private readonly hooks: IHookManager;
  private readonly logger: ILogger;
  private readonly tombstoneDays: number;

  constructor(
    repo: VaultSyncRepository,
    hooks: IHookManager,
    logger: ILogger,
    tombstoneDays = DEFAULT_VAULT_TOMBSTONE_DAYS,
  ) {
    this.repo = repo;
    this.hooks = hooks;
    this.logger = logger;
    this.tombstoneDays = tombstoneDays;
  }

  getTombstoneDays(): number {
    return this.tombstoneDays;
  }

  async sync(ownerId: string, cursor: number, limit: number): Promise<VaultSyncResult> {
    const syncState = await this.repo.getSyncState(ownerId);
    if (syncState && cursor > 0 && cursor < syncState.minValidCursor) {
      throw new VaultCursorExpiredError(
        "Sync cursor has expired. Reset local state and perform a full resync.",
      );
    }

    const rows = await this.repo.findDelta(ownerId, cursor, limit);
    const hasMore = rows.length > limit;
    const items = hasMore ? rows.slice(0, limit) : rows;
    const nextCursor =
      items.length > 0 ? items[items.length - 1]!.syncCursor : (syncState?.currentCursor ?? 0);

    return {
      items,
      cursor: nextCursor,
      latestCursor: syncState?.currentCursor ?? 0,
      hasMore,
      manifestBlob: syncState?.manifestBlob ?? null,
      serverTime: new Date().toISOString(),
    };
  }

  async createItem(ownerId: string, input: CreateVaultSyncItemInput): Promise<VaultSyncItemDoc> {
    const validated = validateCreateVaultSyncItem(input);

    if (validated.clientMutationId) {
      const existingMutation = await this.repo.findMutation(ownerId, validated.clientMutationId);
      if (existingMutation) {
        const existingItem = await this.repo.findItemById(ownerId, existingMutation.itemId);
        if (existingItem) {
          return existingItem;
        }
      }
    }

    const id = validated.id ?? randomUUID();
    const existing = await this.repo.findItemById(ownerId, id);
    if (existing) {
      throw new ConflictError("Vault item with this ID already exists");
    }

    const syncCursor = await this.repo.nextCursor(ownerId, validated.manifestBlob);
    const now = new Date();
    const doc: VaultSyncItemDoc = {
      id,
      ownerId,
      encryptedBlob: validated.encryptedBlob,
      schemaVersion: validated.schemaVersion,
      revision: 1,
      syncCursor,
      status: "active",
      createdAt: now,
      updatedAt: now,
    };

    await this.repo.insertItem(doc);

    if (validated.clientMutationId) {
      await this.repo.recordMutation({
        id: randomUUID(),
        ownerId,
        clientMutationId: validated.clientMutationId,
        itemId: doc.id,
        itemRevision: doc.revision,
        syncCursor: doc.syncCursor,
        createdAt: now,
      });
    }

    this.logger.info("Vault item created", {
      ownerId,
      itemId: doc.id,
      revision: doc.revision,
    });
    await this.hooks.emit(VAULT_SYNC_EVENTS.ITEM_CREATED, {
      ownerId,
      actorId: ownerId,
      actorType: "user",
      itemId: doc.id,
      revision: doc.revision,
    });

    return doc;
  }

  async updateItem(
    ownerId: string,
    id: string,
    input: UpdateVaultSyncItemInput,
  ): Promise<VaultSyncItemDoc> {
    const validated = validateUpdateVaultSyncItem(input);

    if (validated.clientMutationId) {
      const existingMutation = await this.repo.findMutation(ownerId, validated.clientMutationId);
      if (existingMutation) {
        if (existingMutation.itemId !== id) {
          throw new ConflictError("clientMutationId was already used for a different item");
        }
        const existingItem = await this.repo.findItemById(ownerId, existingMutation.itemId);
        if (existingItem) {
          return existingItem;
        }
      }
    }

    const existing = await this.repo.findItemById(ownerId, id);
    if (!existing || existing.status === "deleted") {
      throw new NotFoundError("Vault item not found");
    }

    if (existing.revision !== validated.expectedRevision) {
      throw new VaultRevisionConflictError(
        "Vault item was modified on another device. Resolve the conflict and try again.",
        existing,
      );
    }

    const syncCursor = await this.repo.nextCursor(ownerId, validated.manifestBlob);
    const now = new Date();
    const patch: Partial<VaultSyncItemDoc> = {
      encryptedBlob: validated.encryptedBlob,
      revision: existing.revision + 1,
      syncCursor,
      updatedAt: now,
      ...(validated.schemaVersion !== undefined ? { schemaVersion: validated.schemaVersion } : {}),
    };

    const updated = await this.repo.updateItem(ownerId, id, patch, {
      expectedRevision: validated.expectedRevision,
    });
    if (!updated) {
      const latest = await this.repo.findItemById(ownerId, id);
      if (latest) {
        throw new VaultRevisionConflictError("Vault item revision conflict", latest);
      }
      throw new NotFoundError("Vault item not found");
    }

    if (validated.clientMutationId) {
      await this.repo.recordMutation({
        id: randomUUID(),
        ownerId,
        clientMutationId: validated.clientMutationId,
        itemId: updated.id,
        itemRevision: updated.revision,
        syncCursor: updated.syncCursor,
        createdAt: now,
      });
    }

    this.logger.info("Vault item updated", {
      ownerId,
      itemId: updated.id,
      revision: updated.revision,
    });
    await this.hooks.emit(VAULT_SYNC_EVENTS.ITEM_UPDATED, {
      ownerId,
      actorId: ownerId,
      actorType: "user",
      itemId: updated.id,
      revision: updated.revision,
    });

    return updated;
  }

  async trashItem(
    ownerId: string,
    id: string,
    input: TrashOrDeleteVaultItemInput,
  ): Promise<VaultSyncItemDoc> {
    const validated = validateTrashOrDeleteVaultItem(input);

    if (validated.clientMutationId) {
      const existingMutation = await this.repo.findMutation(ownerId, validated.clientMutationId);
      if (existingMutation) {
        if (existingMutation.itemId !== id) {
          throw new ConflictError("clientMutationId was already used for a different item");
        }
        const existingItem = await this.repo.findItemById(ownerId, existingMutation.itemId);
        if (existingItem) {
          return existingItem;
        }
      }
    }

    const existing = await this.repo.findItemById(ownerId, id);
    if (!existing || existing.status === "deleted") {
      throw new NotFoundError("Vault item not found");
    }

    if (existing.revision !== validated.expectedRevision) {
      throw new VaultRevisionConflictError(
        "Vault item was modified on another device. Resolve the conflict and try again.",
        existing,
      );
    }

    const syncCursor = await this.repo.nextCursor(ownerId, validated.manifestBlob);
    const now = new Date();
    const updated = await this.repo.updateItem(
      ownerId,
      id,
      {
        status: "trashed",
        trashedAt: now,
        revision: existing.revision + 1,
        syncCursor,
        updatedAt: now,
      },
      { expectedRevision: validated.expectedRevision },
    );
    if (!updated) {
      const latest = await this.repo.findItemById(ownerId, id);
      if (latest) {
        throw new VaultRevisionConflictError("Vault item revision conflict", latest);
      }
      throw new NotFoundError("Vault item not found");
    }

    if (validated.clientMutationId) {
      await this.repo.recordMutation({
        id: randomUUID(),
        ownerId,
        clientMutationId: validated.clientMutationId,
        itemId: updated.id,
        itemRevision: updated.revision,
        syncCursor: updated.syncCursor,
        createdAt: now,
      });
    }

    this.logger.info("Vault item trashed", {
      ownerId,
      itemId: updated.id,
      revision: updated.revision,
    });
    await this.hooks.emit(VAULT_SYNC_EVENTS.ITEM_TRASHED, {
      ownerId,
      actorId: ownerId,
      actorType: "user",
      itemId: updated.id,
      revision: updated.revision,
    });

    return updated;
  }

  async restoreItem(
    ownerId: string,
    id: string,
    input: RestoreVaultItemInput,
  ): Promise<VaultSyncItemDoc> {
    const validated = validateRestoreVaultItem(input);

    if (validated.clientMutationId) {
      const existingMutation = await this.repo.findMutation(ownerId, validated.clientMutationId);
      if (existingMutation) {
        if (existingMutation.itemId !== id) {
          throw new ConflictError("clientMutationId was already used for a different item");
        }
        const existingItem = await this.repo.findItemById(ownerId, existingMutation.itemId);
        if (existingItem) {
          return existingItem;
        }
      }
    }

    const existing = await this.repo.findItemById(ownerId, id);
    if (!existing || existing.status !== "trashed") {
      throw new NotFoundError("Vault item not found in trash");
    }

    if (existing.revision !== validated.expectedRevision) {
      throw new VaultRevisionConflictError(
        "Vault item was modified on another device. Resolve the conflict and try again.",
        existing,
      );
    }

    const syncCursor = await this.repo.nextCursor(ownerId, validated.manifestBlob);
    const now = new Date();
    const updated = await this.repo.updateItem(
      ownerId,
      id,
      {
        status: "active",
        revision: existing.revision + 1,
        syncCursor,
        updatedAt: now,
      },
      {
        expectedRevision: validated.expectedRevision,
        unsetFields: ["trashedAt"],
      },
    );
    if (!updated) {
      const latest = await this.repo.findItemById(ownerId, id);
      if (latest) {
        throw new VaultRevisionConflictError("Vault item revision conflict", latest);
      }
      throw new NotFoundError("Vault item not found in trash");
    }

    if (validated.clientMutationId) {
      await this.repo.recordMutation({
        id: randomUUID(),
        ownerId,
        clientMutationId: validated.clientMutationId,
        itemId: updated.id,
        itemRevision: updated.revision,
        syncCursor: updated.syncCursor,
        createdAt: now,
      });
    }

    this.logger.info("Vault item restored", {
      ownerId,
      itemId: updated.id,
      revision: updated.revision,
    });
    await this.hooks.emit(VAULT_SYNC_EVENTS.ITEM_RESTORED, {
      ownerId,
      actorId: ownerId,
      actorType: "user",
      itemId: updated.id,
      revision: updated.revision,
    });

    return updated;
  }

  async permanentlyDeleteItem(
    ownerId: string,
    id: string,
    input: TrashOrDeleteVaultItemInput,
  ): Promise<VaultSyncItemDoc> {
    const validated = validateTrashOrDeleteVaultItem(input);

    if (validated.clientMutationId) {
      const existingMutation = await this.repo.findMutation(ownerId, validated.clientMutationId);
      if (existingMutation) {
        if (existingMutation.itemId !== id) {
          throw new ConflictError("clientMutationId was already used for a different item");
        }
        const existingItem = await this.repo.findItemById(ownerId, existingMutation.itemId);
        if (existingItem) {
          return existingItem;
        }
      }
    }

    const existing = await this.repo.findItemById(ownerId, id);
    if (!existing || existing.status === "deleted") {
      throw new NotFoundError("Vault item not found");
    }

    if (existing.revision !== validated.expectedRevision) {
      throw new VaultRevisionConflictError(
        "Vault item was modified on another device. Resolve the conflict and try again.",
        existing,
      );
    }

    const syncCursor = await this.repo.nextCursor(ownerId, validated.manifestBlob);
    const now = new Date();
    const updated = await this.repo.updateItem(
      ownerId,
      id,
      {
        encryptedBlob: "",
        status: "deleted",
        deletedAt: now,
        revision: existing.revision + 1,
        syncCursor,
        updatedAt: now,
      },
      { expectedRevision: validated.expectedRevision },
    );
    if (!updated) {
      const latest = await this.repo.findItemById(ownerId, id);
      if (latest) {
        throw new VaultRevisionConflictError("Vault item revision conflict", latest);
      }
      throw new NotFoundError("Vault item not found");
    }

    if (validated.clientMutationId) {
      await this.repo.recordMutation({
        id: randomUUID(),
        ownerId,
        clientMutationId: validated.clientMutationId,
        itemId: updated.id,
        itemRevision: updated.revision,
        syncCursor: updated.syncCursor,
        createdAt: now,
      });
    }

    this.logger.info("Vault item permanently deleted", {
      ownerId,
      itemId: updated.id,
      revision: updated.revision,
    });
    await this.hooks.emit(VAULT_SYNC_EVENTS.ITEM_DELETED, {
      ownerId,
      actorId: ownerId,
      actorType: "user",
      itemId: updated.id,
      revision: updated.revision,
    });

    return updated;
  }

  async rotateDekBatch(ownerId: string, input: RotateDekBatchInput): Promise<VaultRotateDekResult> {
    const validated = validateRotateDekBatch(input);

    const seenIds = new Set<string>();
    for (const entry of validated.items) {
      if (seenIds.has(entry.id)) {
        throw new ConflictError("Duplicate item ID in DEK rotation batch");
      }
      seenIds.add(entry.id);
    }

    const existingItems = await Promise.all(
      validated.items.map((entry) => this.repo.findItemById(ownerId, entry.id)),
    );

    for (let i = 0; i < validated.items.length; i++) {
      const entry = validated.items[i]!;
      const existing = existingItems[i];
      if (!existing || existing.status === "deleted") {
        throw new NotFoundError("Vault item not found");
      }
      if (existing.revision !== entry.expectedRevision) {
        throw new VaultRevisionConflictError(
          "Vault item was modified on another device. Reload and retry DEK rotation.",
          existing,
        );
      }
    }

    const now = new Date();
    let latestCursor = 0;

    for (let i = 0; i < validated.items.length; i++) {
      const entry = validated.items[i]!;
      const existing = existingItems[i]!;
      const isLast = i === validated.items.length - 1;
      latestCursor = await this.repo.nextCursor(
        ownerId,
        isLast ? validated.manifestBlob : undefined,
      );

      const updated = await this.repo.updateItem(
        ownerId,
        entry.id,
        {
          encryptedBlob: entry.encryptedBlob,
          ...(entry.schemaVersion !== undefined ? { schemaVersion: entry.schemaVersion } : {}),
          revision: existing.revision + 1,
          syncCursor: latestCursor,
          updatedAt: now,
        },
        { expectedRevision: entry.expectedRevision },
      );
      if (!updated) {
        const latest = await this.repo.findItemById(ownerId, entry.id);
        if (latest) {
          throw new VaultRevisionConflictError("Vault item revision conflict", latest);
        }
        throw new NotFoundError("Vault item not found");
      }
    }

    this.logger.info("Vault DEK rotation batch completed", {
      ownerId,
      updatedCount: validated.items.length,
      cursor: latestCursor,
    });
    await this.hooks.emit(VAULT_SYNC_EVENTS.DEK_ROTATED, {
      ownerId,
      actorId: ownerId,
      actorType: "user",
      updatedCount: validated.items.length,
      cursor: latestCursor,
    });

    return {
      updatedCount: validated.items.length,
      cursor: latestCursor,
    };
  }

  async deleteAllForOwner(ownerId: string): Promise<void> {
    await this.repo.deleteAllByOwnerId(ownerId);
    this.logger.info("Vault data deleted for owner", { ownerId });
  }
}
