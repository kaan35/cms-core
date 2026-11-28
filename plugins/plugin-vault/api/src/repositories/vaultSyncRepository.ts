import type { ICache, ICollection, IDatabase } from "@cms/core";
import { VAULT_SETTING_KEYS } from "../domain/vaultSettings.rules.js";
import type {
  VaultSyncItemDoc,
  VaultMutationDoc,
  VaultSyncStateDoc,
} from "../domain/vaultSync.rules.js";

export interface UpdateVaultSyncItemOptions {
  expectedRevision?: number;
  unsetFields?: string[];
}

export class VaultSyncRepository {
  private readonly itemsCol: ICollection<VaultSyncItemDoc>;
  private readonly syncStateCol: ICollection<VaultSyncStateDoc>;
  private readonly mutationsCol: ICollection<VaultMutationDoc>;
  private readonly metaCol: ICollection<Record<string, unknown>>;
  private readonly settingsCol: ICollection<Record<string, unknown>>;
  private readonly cache?: ICache | undefined;
  private readonly cursorLocks = new Map<string, Promise<unknown>>();

  constructor(db: IDatabase, cache?: ICache) {
    this.itemsCol = db.collection<VaultSyncItemDoc>("cms_vault_items");
    this.syncStateCol = db.collection<VaultSyncStateDoc>("cms_vault_sync_state");
    this.mutationsCol = db.collection<VaultMutationDoc>("cms_vault_mutations");
    this.metaCol = db.collection<Record<string, unknown>>("cms_vault_meta");
    this.settingsCol = db.collection<Record<string, unknown>>("cms_settings");
    this.cache = cache;
  }

  async getSyncState(ownerId: string): Promise<VaultSyncStateDoc | null> {
    return this.syncStateCol.findOne({ ownerId });
  }

  async nextCursor(ownerId: string, manifestBlob?: string): Promise<number> {
    const previous = this.cursorLocks.get(ownerId) ?? Promise.resolve();

    const run = previous.then(() => this.allocateNextCursor(ownerId, manifestBlob));

    const tail = run
      .then(
        () => undefined,
        () => undefined,
      )
      .finally(() => {
        if (this.cursorLocks.get(ownerId) === tail) {
          this.cursorLocks.delete(ownerId);
        }
      });

    this.cursorLocks.set(ownerId, tail);

    return run;
  }

  private async allocateNextCursor(ownerId: string, manifestBlob?: string): Promise<number> {
    const existing = await this.getSyncState(ownerId);
    const now = new Date();

    if (!existing) {
      const initial: VaultSyncStateDoc = {
        ownerId,
        currentCursor: 1,
        minValidCursor: 0,
        ...(manifestBlob !== undefined ? { manifestBlob } : {}),
        updatedAt: now,
      };
      await this.syncStateCol.insertOne(initial);
      return 1;
    }

    const next = existing.currentCursor + 1;
    const patch: Partial<VaultSyncStateDoc> = {
      currentCursor: next,
      updatedAt: now,
      ...(manifestBlob !== undefined ? { manifestBlob } : {}),
    };
    await this.syncStateCol.updateOne({ ownerId }, { $set: patch });
    return next;
  }

  async setMinValidCursor(ownerId: string, minValidCursor: number): Promise<void> {
    const existing = await this.getSyncState(ownerId);
    const now = new Date();

    if (!existing) {
      await this.syncStateCol.insertOne({
        ownerId,
        currentCursor: minValidCursor,
        minValidCursor,
        updatedAt: now,
      });
      return;
    }

    await this.syncStateCol.updateOne(
      { ownerId },
      {
        $set: {
          minValidCursor,
          updatedAt: now,
        },
      },
    );
  }

  async findItemById(ownerId: string, id: string): Promise<VaultSyncItemDoc | null> {
    return this.itemsCol.findOne({ ownerId, id });
  }

  async findDelta(
    ownerId: string,
    afterCursor: number,
    limit: number,
  ): Promise<VaultSyncItemDoc[]> {
    return this.itemsCol.find(
      { ownerId, syncCursor: { $gt: afterCursor } },
      { sort: { syncCursor: 1 }, limit: limit + 1 },
    );
  }

  async insertItem(doc: VaultSyncItemDoc): Promise<void> {
    await this.itemsCol.insertOne(doc);
  }

  async updateItem(
    ownerId: string,
    id: string,
    patch: Partial<VaultSyncItemDoc>,
    options?: UpdateVaultSyncItemOptions,
  ): Promise<VaultSyncItemDoc | null> {
    const filter: Record<string, unknown> =
      options?.expectedRevision !== undefined
        ? { ownerId, id, revision: options.expectedRevision }
        : { ownerId, id };

    const updateDoc: Record<string, unknown> = { $set: patch };
    if (options?.unsetFields && options.unsetFields.length > 0) {
      updateDoc["$unset"] = Object.fromEntries(options.unsetFields.map((field) => [field, ""]));
    }

    const res = await this.itemsCol.updateMany(filter, updateDoc);
    if (res.modifiedCount === 0) {
      return null;
    }

    return this.findItemById(ownerId, id);
  }

  async findMutation(ownerId: string, clientMutationId: string): Promise<VaultMutationDoc | null> {
    return this.mutationsCol.findOne({ ownerId, clientMutationId });
  }

  async recordMutation(doc: VaultMutationDoc): Promise<void> {
    await this.mutationsCol.insertOne(doc);
  }

  async deleteAllByOwnerId(ownerId: string): Promise<void> {
    const settingKeys = Object.values(VAULT_SETTING_KEYS).map((baseKey) => {
      const suffix = baseKey.startsWith("vault.") ? baseKey.slice("vault.".length) : baseKey;
      return `vault:${ownerId}.${suffix}`;
    });

    await Promise.all([
      this.itemsCol.deleteMany({ ownerId }),
      this.syncStateCol.deleteMany({ ownerId }),
      this.mutationsCol.deleteMany({ ownerId }),
      this.metaCol.deleteMany({ ownerId }),
      this.settingsCol.deleteMany({ key: { $in: settingKeys } }),
      ...(this.cache ? settingKeys.map((k) => this.cache!.del(`setting:${k}`)) : []),
    ]);
  }
}
