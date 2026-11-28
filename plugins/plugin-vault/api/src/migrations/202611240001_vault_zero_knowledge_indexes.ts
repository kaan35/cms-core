import type { IDatabase, Migration } from "@cms/core";

const VAULT_MUTATION_TTL_SECONDS = 30 * 24 * 60 * 60;

export const vaultZeroKnowledgeIndexesMigration: Migration = {
  id: "202611240001_vault_zero_knowledge_indexes",
  async up(db: IDatabase): Promise<void> {
    const itemsCol = db.collection("cms_vault_items");
    const syncStateCol = db.collection("cms_vault_sync_state");
    const mutationsCol = db.collection("cms_vault_mutations");
    await Promise.all([
      itemsCol.createIndex({ ownerId: 1, id: 1 }, { unique: true }),
      itemsCol.createIndex({ ownerId: 1, syncCursor: 1 }),
      itemsCol.createIndex({ ownerId: 1, status: 1 }),
      syncStateCol.createIndex({ ownerId: 1 }, { unique: true }),
      mutationsCol.createIndex({ ownerId: 1, clientMutationId: 1 }, { unique: true }),
      mutationsCol.createIndex(
        { createdAt: 1 },
        { expireAfterSeconds: VAULT_MUTATION_TTL_SECONDS },
      ),
    ]);
  },
  async down(db: IDatabase): Promise<void> {
    void db;
  },
};
