import type { IDatabase } from "../types/IDatabase.js";
import type { Migration } from "../types/plugin.js";

export const migration: Migration = {
  id: "202611080001_ensure_entity_unique_indexes",
  description: "Ensure unique id, role name, session, and token indexes across all collections",
  up: async (db: IDatabase): Promise<void> => {
    await Promise.all([
      db.collection("cms_migrations").createIndex({ id: 1 }, { unique: true }),
      db.collection("cms_users").createIndex({ id: 1 }, { unique: true }),
      db.collection("cms_roles").createIndex({ id: 1 }, { unique: true }),
      db.collection("cms_roles").createIndex({ name: 1 }, { unique: true }),
      db.collection("cms_sessions").createIndex({ id: 1 }, { unique: true }),
      db.collection("cms_sessions").createIndex({ userId: 1 }),
      db.collection("cms_api_tokens").createIndex({ id: 1 }, { unique: true }),
      db.collection("cms_api_tokens").createIndex({ tokenHash: 1 }, { unique: true }),
      db.collection("cms_api_tokens").createIndex({ userId: 1 }),
      db.collection("cms_audit_log").createIndex({ id: 1 }, { unique: true }),
      db.collection("cms_media").createIndex({ id: 1 }, { unique: true }),
      db.collection("cms_pages").createIndex({ id: 1 }, { unique: true }),
      db.collection("cms_blog_posts").createIndex({ id: 1 }, { unique: true }),
      db.collection("cms_forms").createIndex({ id: 1 }, { unique: true }),
      db.collection("cms_form_submissions").createIndex({ id: 1 }, { unique: true }),
    ]);
  },
};
