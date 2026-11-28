import type { IDatabase, Migration } from "@cms/core";

export const dropVaultV1IndexesMigration: Migration = {
  id: "202611280001_drop_vault_v1_indexes",
  async up(db: IDatabase): Promise<void> {
    const itemsCol = db.collection("cms_vault_items");
    await Promise.all([
      itemsCol.dropIndex({ id: 1 }),
      itemsCol.dropIndex({ category: 1 }),
      itemsCol.dropIndex({ createdAt: -1 }),
    ]);
  },
  async down(db: IDatabase): Promise<void> {
    void db;
  },
};
