import type { ICollection, IDatabase } from "@cms/core";
import type { VaultMetaDoc } from "../domain/vaultMeta.rules.js";

export interface UpdateVaultMetaOptions {
  expectedMetaRevision?: number;
  unsetFields?: string[];
}

export class VaultMetaRepository {
  private readonly col: ICollection<VaultMetaDoc>;

  constructor(db: IDatabase) {
    this.col = db.collection<VaultMetaDoc>("cms_vault_meta");
  }

  async findByOwnerId(ownerId: string): Promise<VaultMetaDoc | null> {
    return this.col.findOne({ ownerId });
  }

  async create(doc: VaultMetaDoc): Promise<VaultMetaDoc> {
    await this.col.insertOne(doc);
    return doc;
  }

  async updateByOwnerId(
    ownerId: string,
    patch: Partial<VaultMetaDoc>,
    options?: UpdateVaultMetaOptions,
  ): Promise<VaultMetaDoc | null> {
    const filter: Record<string, unknown> =
      options?.expectedMetaRevision !== undefined
        ? { ownerId, metaRevision: options.expectedMetaRevision }
        : { ownerId };

    const updateDoc: Record<string, unknown> = { $set: patch };
    if (options?.unsetFields && options.unsetFields.length > 0) {
      updateDoc["$unset"] = Object.fromEntries(options.unsetFields.map((field) => [field, ""]));
    }

    const res = await this.col.updateMany(filter, updateDoc);
    if (res.modifiedCount === 0) {
      return null;
    }

    return this.findByOwnerId(ownerId);
  }

  async deleteByOwnerId(ownerId: string): Promise<boolean> {
    const existing = await this.findByOwnerId(ownerId);
    if (!existing) {
      return false;
    }

    await this.col.deleteOne({ ownerId });
    return true;
  }
}
