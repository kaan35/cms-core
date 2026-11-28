import { EVENTS, validateWithSchema } from "@cms/core";
import { z } from "zod";

export const VAULT_KDF_PBKDF2_SHA512 = "pbkdf2-sha512" as const;
export const MIN_VAULT_KDF_ITERATIONS = 600_000;
export const MAX_VAULT_KDF_ITERATIONS = 5_000_000;

export const VAULT_META_EVENTS = {
  INITIALIZED: EVENTS.VAULT.META_INITIALIZED,
  UPDATED: EVENTS.VAULT.META_UPDATED,
} as const;

export interface VaultMetaDoc extends Record<string, unknown> {
  id: string;
  ownerId: string;
  vaultId: string;
  kdf: "pbkdf2-sha512";
  kdfIterations: number;
  saltBase64: string;
  wrappedDek: string;
  recoverySaltBase64: string;
  recoveryWrappedDek: string;
  canary: string;
  hasKeyfile: boolean;
  keyfileFingerprint?: string | undefined;
  schemaVersion: number;
  metaRevision: number;
  createdAt: Date;
  updatedAt: Date;
}

export const InitVaultMetaSchema = z.object({
  vaultId: z.string().min(1).max(128),
  kdf: z.literal(VAULT_KDF_PBKDF2_SHA512),
  kdfIterations: z.number().int().min(MIN_VAULT_KDF_ITERATIONS).max(MAX_VAULT_KDF_ITERATIONS),
  saltBase64: z.string().min(16).max(256),
  wrappedDek: z.string().min(16).max(2048),
  recoverySaltBase64: z.string().min(16).max(256),
  recoveryWrappedDek: z.string().min(16).max(2048),
  canary: z.string().min(16).max(2048),
  hasKeyfile: z.boolean(),
  keyfileFingerprint: z.string().min(1).max(128).optional(),
  schemaVersion: z.number().int().min(1).max(100).optional().default(1),
});

export type InitVaultMetaInput = z.input<typeof InitVaultMetaSchema>;
export type ValidatedInitVaultMeta = z.output<typeof InitVaultMetaSchema>;

export const UpdateVaultMetaSchema = z
  .object({
    expectedMetaRevision: z.number().int().min(1),
    kdf: z.literal(VAULT_KDF_PBKDF2_SHA512),
    kdfIterations: z.number().int().min(MIN_VAULT_KDF_ITERATIONS).max(MAX_VAULT_KDF_ITERATIONS),
    saltBase64: z.string().min(16).max(256),
    wrappedDek: z.string().min(16).max(2048),
    hasKeyfile: z.boolean(),
    keyfileFingerprint: z.string().min(1).max(128).nullable().optional(),
    canary: z.string().min(16).max(2048).optional(),
    recoverySaltBase64: z.string().min(16).max(256).optional(),
    recoveryWrappedDek: z.string().min(16).max(2048).optional(),
  })
  .refine(
    (data) => (data.recoverySaltBase64 === undefined) === (data.recoveryWrappedDek === undefined),
    {
      message: "recoverySaltBase64 and recoveryWrappedDek must be provided together",
      path: ["recoveryWrappedDek"],
    },
  );

export type UpdateVaultMetaInput = z.input<typeof UpdateVaultMetaSchema>;
export type ValidatedUpdateVaultMeta = z.output<typeof UpdateVaultMetaSchema>;

export const VaultMetaDocSchema = z.object({
  id: z.string().max(128),
  ownerId: z.string().max(128),
  vaultId: z.string().max(128),
  kdf: z.literal(VAULT_KDF_PBKDF2_SHA512),
  kdfIterations: z.number().int().min(MIN_VAULT_KDF_ITERATIONS).max(MAX_VAULT_KDF_ITERATIONS),
  saltBase64: z.string().max(256),
  wrappedDek: z.string().max(2048),
  recoverySaltBase64: z.string().max(256),
  recoveryWrappedDek: z.string().max(2048),
  canary: z.string().max(2048),
  hasKeyfile: z.boolean(),
  keyfileFingerprint: z.string().max(128).optional(),
  schemaVersion: z.number().int().min(1).max(100),
  metaRevision: z.number().int().min(1),
  createdAt: z.string().max(64),
  updatedAt: z.string().max(64),
});

export const VaultMetaResponseSchema = z.object({
  initialized: z.boolean(),
  meta: VaultMetaDocSchema.optional(),
});

export type VaultMetaResponse = z.infer<typeof VaultMetaResponseSchema>;

export function validateInitVaultMeta(data: unknown): ValidatedInitVaultMeta {
  return validateWithSchema(InitVaultMetaSchema, data);
}

export function validateUpdateVaultMeta(data: unknown): ValidatedUpdateVaultMeta {
  return validateWithSchema(UpdateVaultMetaSchema, data);
}
