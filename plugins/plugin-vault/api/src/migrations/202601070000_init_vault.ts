import type { IDatabase, Migration } from "@cms/core";

export const initVaultMigration: Migration = {
  id: "202601070000_init_vault",
  async up(db: IDatabase): Promise<void> {
    const col = db.collection("cms_vault_items");
    const metaCol = db.collection("cms_vault_meta");
    await Promise.all([
      col.createIndex({ id: 1 }, { unique: true }),
      col.createIndex({ category: 1 }),
      col.createIndex({ createdAt: -1 }),
      metaCol.createIndex({ ownerId: 1 }, { unique: true }),
      metaCol.createIndex({ vaultId: 1 }, { unique: true }),
    ]);
  },
  async down(db: IDatabase): Promise<void> {
    void db;
  },
};
