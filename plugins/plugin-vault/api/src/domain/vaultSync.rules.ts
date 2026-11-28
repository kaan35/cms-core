import { EVENTS, validateWithSchema } from "@cms/core";
import { z } from "zod";

export const MAX_VAULT_BLOB_LENGTH = 65_536;
export const MAX_VAULT_MANIFEST_LENGTH = 262_144;
export const DEFAULT_VAULT_TOMBSTONE_DAYS = 90;

export const VAULT_SYNC_EVENTS = {
  ITEM_CREATED: EVENTS.VAULT.CREATED,
  ITEM_UPDATED: EVENTS.VAULT.UPDATED,
  ITEM_TRASHED: EVENTS.VAULT.TRASHED,
  ITEM_RESTORED: EVENTS.VAULT.RESTORED,
  ITEM_DELETED: EVENTS.VAULT.DELETED,
  DEK_ROTATED: EVENTS.VAULT.DEK_ROTATED,
} as const;

export type VaultSyncItemStatus = "active" | "trashed" | "deleted";

export interface VaultSyncItemDoc extends Record<string, unknown> {
  id: string;
  ownerId: string;
  encryptedBlob: string;
  schemaVersion: number;
  revision: number;
  syncCursor: number;
  status: VaultSyncItemStatus;
  trashedAt?: Date | undefined;
  deletedAt?: Date | undefined;
  createdAt: Date;
  updatedAt: Date;
}

export interface VaultSyncStateDoc extends Record<string, unknown> {
  ownerId: string;
  currentCursor: number;
  minValidCursor: number;
  manifestBlob?: string | undefined;
  updatedAt: Date;
}

export interface VaultMutationDoc extends Record<string, unknown> {
  id: string;
  ownerId: string;
  clientMutationId: string;
  itemId: string;
  itemRevision: number;
  syncCursor: number;
  createdAt: Date;
}

export const VaultSyncItemIdParamSchema = z.object({
  id: z.string().min(1).max(128),
});

export type VaultSyncItemIdParam = z.infer<typeof VaultSyncItemIdParamSchema>;

export const VaultSyncQuerySchema = z.object({
  cursor: z.coerce.number().int().min(0).optional().default(0),
  limit: z.coerce.number().int().min(1).max(200).optional().default(100),
});

export type VaultSyncQuery = z.input<typeof VaultSyncQuerySchema>;
export type ValidatedVaultSyncQuery = z.output<typeof VaultSyncQuerySchema>;

export const CreateVaultSyncItemSchema = z.object({
  id: z.string().min(1).max(128).optional(),
  encryptedBlob: z.string().min(16).max(MAX_VAULT_BLOB_LENGTH),
  schemaVersion: z.number().int().min(1).max(100).optional().default(1),
  clientMutationId: z.string().min(1).max(128).optional(),
  manifestBlob: z.string().min(16).max(MAX_VAULT_MANIFEST_LENGTH).optional(),
});

export type CreateVaultSyncItemInput = z.input<typeof CreateVaultSyncItemSchema>;
export type ValidatedCreateVaultSyncItem = z.output<typeof CreateVaultSyncItemSchema>;

export const UpdateVaultSyncItemSchema = z.object({
  encryptedBlob: z.string().min(16).max(MAX_VAULT_BLOB_LENGTH),
  expectedRevision: z.number().int().min(1),
  schemaVersion: z.number().int().min(1).max(100).optional(),
  clientMutationId: z.string().min(1).max(128).optional(),
  manifestBlob: z.string().min(16).max(MAX_VAULT_MANIFEST_LENGTH).optional(),
});

export type UpdateVaultSyncItemInput = z.input<typeof UpdateVaultSyncItemSchema>;
export type ValidatedUpdateVaultSyncItem = z.output<typeof UpdateVaultSyncItemSchema>;

export const TrashOrDeleteVaultItemSchema = z.object({
  expectedRevision: z.number().int().min(1),
  clientMutationId: z.string().min(1).max(128).optional(),
  manifestBlob: z.string().min(16).max(MAX_VAULT_MANIFEST_LENGTH).optional(),
});

export type TrashOrDeleteVaultItemInput = z.input<typeof TrashOrDeleteVaultItemSchema>;
export type ValidatedTrashOrDeleteVaultItem = z.output<typeof TrashOrDeleteVaultItemSchema>;

export const RestoreVaultItemSchema = z.object({
  expectedRevision: z.number().int().min(1),
  clientMutationId: z.string().min(1).max(128).optional(),
  manifestBlob: z.string().min(16).max(MAX_VAULT_MANIFEST_LENGTH).optional(),
});

export type RestoreVaultItemInput = z.input<typeof RestoreVaultItemSchema>;
export type ValidatedRestoreVaultItem = z.output<typeof RestoreVaultItemSchema>;

export const RotateDekBatchItemSchema = z.object({
  id: z.string().min(1).max(128),
  expectedRevision: z.number().int().min(1),
  encryptedBlob: z.string().min(16).max(MAX_VAULT_BLOB_LENGTH),
  schemaVersion: z.number().int().min(1).max(100).optional(),
});

export const RotateDekBatchSchema = z.object({
  items: z.array(RotateDekBatchItemSchema).min(1).max(200),
  manifestBlob: z.string().min(16).max(MAX_VAULT_MANIFEST_LENGTH).optional(),
});

export type RotateDekBatchInput = z.input<typeof RotateDekBatchSchema>;
export type ValidatedRotateDekBatch = z.output<typeof RotateDekBatchSchema>;

export const VaultSyncItemSchema = z.object({
  id: z.string().max(128),
  ownerId: z.string().max(128),
  encryptedBlob: z.string().max(MAX_VAULT_BLOB_LENGTH),
  schemaVersion: z.number().int().min(1).max(100),
  revision: z.number().int().min(1),
  syncCursor: z.number().int().min(0),
  status: z.enum(["active", "trashed", "deleted"]),
  trashedAt: z.string().max(64).optional(),
  deletedAt: z.string().max(64).optional(),
  createdAt: z.string().max(64),
  updatedAt: z.string().max(64),
});

export const VaultSyncItemResponseSchema = z.object({
  item: VaultSyncItemSchema,
});

export const VaultSyncResponseSchema = z.object({
  items: z.array(VaultSyncItemSchema).max(200),
  cursor: z.number().int().min(0),
  latestCursor: z.number().int().min(0),
  hasMore: z.boolean(),
  manifestBlob: z.string().max(MAX_VAULT_MANIFEST_LENGTH).nullable(),
  serverTime: z.string().max(64),
});

export const VaultRotateDekResponseSchema = z.object({
  updatedCount: z.number().int().min(0),
  cursor: z.number().int().min(0),
});

export const VaultConflictResponseSchema = z.object({
  error: z.string().max(512),
  code: z.literal("CONFLICT"),
  currentItem: VaultSyncItemSchema,
});

export function validateVaultSyncQuery(data: unknown): ValidatedVaultSyncQuery {
  return validateWithSchema(VaultSyncQuerySchema, data);
}

export function validateCreateVaultSyncItem(data: unknown): ValidatedCreateVaultSyncItem {
  return validateWithSchema(CreateVaultSyncItemSchema, data);
}

export function validateUpdateVaultSyncItem(data: unknown): ValidatedUpdateVaultSyncItem {
  return validateWithSchema(UpdateVaultSyncItemSchema, data);
}

export function validateTrashOrDeleteVaultItem(data: unknown): ValidatedTrashOrDeleteVaultItem {
  return validateWithSchema(TrashOrDeleteVaultItemSchema, data);
}

export function validateRestoreVaultItem(data: unknown): ValidatedRestoreVaultItem {
  return validateWithSchema(RestoreVaultItemSchema, data);
}

export function validateRotateDekBatch(data: unknown): ValidatedRotateDekBatch {
  return validateWithSchema(RotateDekBatchSchema, data);
}
