import type { ICollection, IDatabase } from "@cms/core";
import type { VaultMetaDoc } from "../domain/vaultMeta.rules.js";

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
  ): Promise<VaultMetaDoc | null> {
    const existing = await this.findByOwnerId(ownerId);
    if (!existing) {
      return null;
    }

    await this.col.updateOne({ ownerId }, { $set: patch });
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
