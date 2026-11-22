export const VAULT_KDF_PBKDF2_SHA512 = "pbkdf2-sha512" as const;
export const MIN_PBKDF2_ITERATIONS = 600_000;
export const DEFAULT_PBKDF2_ITERATIONS = 600_000;
export const MIN_MASTER_PASSWORD_LENGTH = 12;
export const DEFAULT_MAX_KEYFILE_BYTES = 1_048_576;
export const VAULT_CRYPTO_SCHEMA_VERSION = 1;

const BLOB_VERSION_PREFIX = "v1";
const AES_GCM_IV_BYTES = 12;
const AES_GCM_TAG_BITS = 128;
const AES_GCM_TAG_BYTES = AES_GCM_TAG_BITS / 8;
const SALT_BYTES = 32;
const MIN_SALT_BYTES = 16;
const DEK_BYTES = 32;
const RECOVERY_KEY_BYTES = 32;
const RECOVERY_KEY_HEX_LENGTH = RECOVERY_KEY_BYTES * 2;
const RECOVERY_KEY_GROUP_SIZE = 8;
const KEYFILE_FINGERPRINT_BYTES = 8;
const KEYFILE_SEPARATOR_BYTE = 0x00;
const BASE64_CHUNK_SIZE = 0x8000;
const CANARY_PLAINTEXT = "cms-vault-v2-canary-ok";

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder("utf-8", { fatal: true });

export type VaultKdfType = typeof VAULT_KDF_PBKDF2_SHA512;

export interface PasswordStrengthResult {
  valid: boolean;
  score: "weak" | "fair" | "strong";
  reason?: string;
}

export interface KeyfileInfo {
  digestBytes: Uint8Array;
  digestHex: string;
  fingerprint: string;
}

export interface VaultCryptoMeta {
  vaultId: string;
  kdf: VaultKdfType;
  kdfIterations: number;
  saltBase64: string;
  wrappedDek: string;
  recoverySaltBase64: string;
  recoveryWrappedDek: string;
  canary: string;
  hasKeyfile: boolean;
  keyfileFingerprint?: string | undefined;
  schemaVersion: number;
}

export interface InitializedVaultCrypto {
  meta: VaultCryptoMeta;
  dek: CryptoKey;
  recoveryKey: string;
}

export interface InitializeVaultCryptoOptions {
  keyfileBytes?: Uint8Array;
  iterations?: number;
  vaultId?: string;
}

export interface RewrapVaultDekOptions {
  currentKeyfileBytes?: Uint8Array;
  newKeyfileBytes?: Uint8Array;
  iterations?: number;
}

function toBufferSource(bytes: Uint8Array): Uint8Array<ArrayBuffer> {
  if (bytes.buffer instanceof ArrayBuffer) {
    return new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  }
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return copy;
}

function bytesToHex(bytes: Uint8Array): string {
  const parts: string[] = [];
  for (let i = 0; i < bytes.byteLength; i += 1) {
    const value = bytes[i];
    if (value !== undefined) {
      parts.push(value.toString(16).padStart(2, "0"));
    }
  }
  return parts.join("");
}

function formatKeyfileFingerprint(digestBytes: Uint8Array): string {
  const parts: string[] = [];
  const limit = Math.min(KEYFILE_FINGERPRINT_BYTES, digestBytes.byteLength);
  for (let i = 0; i < limit; i += 1) {
    const value = digestBytes[i];
    if (value !== undefined) {
      parts.push(value.toString(16).padStart(2, "0").toUpperCase());
    }
  }
  return parts.join(":");
}

function formatRecoveryKey(rawBytes: Uint8Array): string {
  const hex = bytesToHex(rawBytes).toUpperCase();
  const groups: string[] = [];
  for (let i = 0; i < hex.length; i += RECOVERY_KEY_GROUP_SIZE) {
    groups.push(hex.slice(i, i + RECOVERY_KEY_GROUP_SIZE));
  }
  return groups.join("-");
}

function normalizeRecoveryKey(recoveryKey: string): string {
  const compact = recoveryKey
    .trim()
    .replace(/[\s-]+/g, "")
    .toUpperCase();
  if (compact.length !== RECOVERY_KEY_HEX_LENGTH || !/^[0-9A-F]+$/.test(compact)) {
    throw new Error("Invalid recovery key format.");
  }
  return compact;
}

function assertValidIterations(iterations: number): void {
  if (!Number.isInteger(iterations) || iterations < MIN_PBKDF2_ITERATIONS) {
    throw new Error(
      `PBKDF2 iterations must be an integer greater than or equal to ${MIN_PBKDF2_ITERATIONS}.`,
    );
  }
}

function assertNonEmptyId(value: string, fieldName: string): void {
  if (value.trim().length === 0) {
    throw new Error(`${fieldName} must be a non-empty string.`);
  }
}

function assertValidVaultCryptoMeta(meta: VaultCryptoMeta): void {
  assertNonEmptyId(meta.vaultId, "vaultId");
  if (meta.kdf !== VAULT_KDF_PBKDF2_SHA512) {
    throw new Error(`Unsupported vault KDF algorithm: ${String(meta.kdf)}.`);
  }
  assertValidIterations(meta.kdfIterations);
}

function buildDekAad(vaultId: string): string {
  return `cms:vault:v2:dek:${vaultId}`;
}

function buildRecoveryAad(vaultId: string): string {
  return `cms:vault:v2:recovery:${vaultId}`;
}

function buildCanaryAad(vaultId: string): string {
  return `cms:vault:v2:canary:${vaultId}`;
}

function buildItemAad(vaultId: string, itemId: string, schemaVersion: number): string {
  return `cms:vault:v2:item:${vaultId}:${itemId}:v${schemaVersion}`;
}

function generateRandomBytes(length: number): Uint8Array<ArrayBuffer> {
  assertSecureCryptoContext();
  const bytes = new Uint8Array(length);
  globalThis.crypto.getRandomValues(bytes);
  return bytes;
}

export function assertSecureCryptoContext(): SubtleCrypto {
  if (
    typeof globalThis.crypto === "undefined" ||
    typeof globalThis.crypto.subtle === "undefined" ||
    typeof globalThis.crypto.getRandomValues !== "function"
  ) {
    throw new Error(
      "WebCrypto SubtleCrypto is unavailable. Vault cryptography requires a secure context (HTTPS or localhost).",
    );
  }
  return globalThis.crypto.subtle;
}

export function normalizeMasterPassword(password: string): string {
  return password.normalize("NFKC");
}

export function validateMasterPasswordStrength(password: string): PasswordStrengthResult {
  const normalized = normalizeMasterPassword(password);
  if (normalized.length < MIN_MASTER_PASSWORD_LENGTH) {
    return {
      valid: false,
      score: "weak",
      reason: `Master password must be at least ${MIN_MASTER_PASSWORD_LENGTH} characters long.`,
    };
  }

  const hasLower = /\p{Ll}/u.test(normalized);
  const hasUpper = /\p{Lu}/u.test(normalized);
  const hasDigit = /\p{Nd}/u.test(normalized);
  const hasSymbol = /[^\p{L}\p{Nd}]/u.test(normalized);
  const classCount = Number(hasLower) + Number(hasUpper) + Number(hasDigit) + Number(hasSymbol);

  if (normalized.length >= 16 || classCount >= 3) {
    return {
      valid: true,
      score: "strong",
    };
  }

  return {
    valid: true,
    score: "fair",
  };
}

export async function hashKeyfile(
  bytes: Uint8Array,
  maxBytes = DEFAULT_MAX_KEYFILE_BYTES,
): Promise<KeyfileInfo> {
  const subtle = assertSecureCryptoContext();
  if (!Number.isInteger(maxBytes) || maxBytes <= 0) {
    throw new Error("maxBytes must be a positive integer.");
  }
  if (bytes.byteLength === 0) {
    throw new Error("Keyfile cannot be empty.");
  }
  if (bytes.byteLength > maxBytes) {
    throw new Error(`Keyfile exceeds maximum allowed size of ${maxBytes} bytes.`);
  }

  const digestBuffer = await subtle.digest("SHA-256", toBufferSource(bytes));
  const digestBytes = new Uint8Array(digestBuffer);
  const digestHex = bytesToHex(digestBytes);
  const fingerprint = formatKeyfileFingerprint(digestBytes);

  return {
    digestBytes,
    digestHex,
    fingerprint,
  };
}

export function bytesToBase64(bytes: Uint8Array): string {
  const chunks: string[] = [];
  for (let offset = 0; offset < bytes.byteLength; offset += BASE64_CHUNK_SIZE) {
    const end = Math.min(offset + BASE64_CHUNK_SIZE, bytes.byteLength);
    const slice = bytes.subarray(offset, end);
    chunks.push(String.fromCharCode(...slice));
  }
  return btoa(chunks.join(""));
}

export function base64ToBytes(base64: string): Uint8Array<ArrayBuffer> {
  if (base64.length % 4 !== 0 || !/^[A-Za-z0-9+/]*={0,2}$/.test(base64)) {
    throw new Error("Invalid Base64 input.");
  }
  const binary = atob(base64);
  const output = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    output[i] = binary.charCodeAt(i);
  }
  return output;
}

export function buildSecretMaterial(
  masterPassword: string,
  keyfileDigest?: Uint8Array,
): Uint8Array<ArrayBuffer> {
  const normalized = normalizeMasterPassword(masterPassword);
  const passwordBytes = textEncoder.encode(normalized);

  if (keyfileDigest === undefined) {
    return passwordBytes;
  }

  if (keyfileDigest.byteLength === 0) {
    passwordBytes.fill(0);
    throw new Error("Keyfile digest cannot be empty.");
  }

  const combined = new Uint8Array(passwordBytes.byteLength + 1 + keyfileDigest.byteLength);
  combined.set(passwordBytes, 0);
  combined[passwordBytes.byteLength] = KEYFILE_SEPARATOR_BYTE;
  combined.set(keyfileDigest, passwordBytes.byteLength + 1);
  passwordBytes.fill(0);
  return combined;
}

export async function deriveKek(
  secretMaterial: Uint8Array,
  salt: Uint8Array,
  iterations: number,
): Promise<CryptoKey> {
  const subtle = assertSecureCryptoContext();
  assertValidIterations(iterations);

  if (secretMaterial.byteLength === 0) {
    throw new Error("Secret material cannot be empty.");
  }
  if (salt.byteLength < MIN_SALT_BYTES) {
    throw new Error(`KDF salt must be at least ${MIN_SALT_BYTES} bytes.`);
  }

  const baseKey = await subtle.importKey("raw", toBufferSource(secretMaterial), "PBKDF2", false, [
    "deriveKey",
  ]);

  return subtle.deriveKey(
    {
      name: "PBKDF2",
      salt: toBufferSource(salt),
      iterations,
      hash: "SHA-512",
    },
    baseKey,
    {
      name: "AES-GCM",
      length: 256,
    },
    false,
    ["encrypt", "decrypt"],
  );
}

async function encryptAesGcmBlob(
  key: CryptoKey,
  plaintext: Uint8Array,
  aad: string,
): Promise<string> {
  const subtle = assertSecureCryptoContext();
  const iv = generateRandomBytes(AES_GCM_IV_BYTES);
  const additionalData = textEncoder.encode(aad);

  const cipherBuffer = await subtle.encrypt(
    {
      name: "AES-GCM",
      iv,
      additionalData,
      tagLength: AES_GCM_TAG_BITS,
    },
    key,
    toBufferSource(plaintext),
  );

  const cipherBytes = new Uint8Array(cipherBuffer);
  return `${BLOB_VERSION_PREFIX}:${bytesToBase64(iv)}:${bytesToBase64(cipherBytes)}`;
}

async function decryptAesGcmBlob(
  key: CryptoKey,
  encryptedBlob: string,
  aad: string,
): Promise<Uint8Array<ArrayBuffer>> {
  const subtle = assertSecureCryptoContext();
  const parts = encryptedBlob.split(":");
  if (parts.length !== 3) {
    throw new Error("Malformed encrypted blob format.");
  }

  const [version, ivBase64, cipherBase64] = parts;
  if (version !== BLOB_VERSION_PREFIX || !ivBase64 || !cipherBase64) {
    throw new Error("Unsupported or incomplete encrypted blob.");
  }

  const iv = base64ToBytes(ivBase64);
  if (iv.byteLength !== AES_GCM_IV_BYTES) {
    throw new Error("Invalid encrypted blob IV length.");
  }

  const ciphertext = base64ToBytes(cipherBase64);
  if (ciphertext.byteLength < AES_GCM_TAG_BYTES) {
    throw new Error("Encrypted blob ciphertext is truncated.");
  }

  const additionalData = textEncoder.encode(aad);
  const plainBuffer = await subtle.decrypt(
    {
      name: "AES-GCM",
      iv,
      additionalData,
      tagLength: AES_GCM_TAG_BITS,
    },
    key,
    ciphertext,
  );

  return new Uint8Array(plainBuffer);
}

async function importNonExtractableDek(rawDek: Uint8Array): Promise<CryptoKey> {
  const subtle = assertSecureCryptoContext();
  if (rawDek.byteLength !== DEK_BYTES) {
    throw new Error("Invalid DEK length.");
  }

  return subtle.importKey(
    "raw",
    toBufferSource(rawDek),
    {
      name: "AES-GCM",
      length: 256,
    },
    false,
    ["encrypt", "decrypt"],
  );
}

async function verifyCanary(dek: CryptoKey, vaultId: string, canaryBlob: string): Promise<void> {
  const decryptedBytes = await decryptAesGcmBlob(dek, canaryBlob, buildCanaryAad(vaultId));
  const decryptedText = textDecoder.decode(decryptedBytes);
  if (decryptedText !== CANARY_PLAINTEXT) {
    throw new Error("Vault canary verification failed.");
  }
}

async function resolveUnlockKeyfile(
  meta: VaultCryptoMeta,
  keyfileBytes?: Uint8Array,
): Promise<KeyfileInfo | undefined> {
  if (meta.hasKeyfile) {
    if (keyfileBytes === undefined) {
      throw new Error("A keyfile is required to unlock this vault.");
    }
    const keyfileInfo = await hashKeyfile(keyfileBytes);
    if (
      meta.keyfileFingerprint !== undefined &&
      keyfileInfo.fingerprint !== meta.keyfileFingerprint
    ) {
      keyfileInfo.digestBytes.fill(0);
      throw new Error("Keyfile fingerprint does not match this vault.");
    }
    return keyfileInfo;
  }

  if (keyfileBytes !== undefined) {
    throw new Error("This vault is not configured to use a keyfile.");
  }

  return undefined;
}

export async function initializeVaultCrypto(
  masterPassword: string,
  options?: InitializeVaultCryptoOptions,
): Promise<InitializedVaultCrypto> {
  assertSecureCryptoContext();

  const strength = validateMasterPasswordStrength(masterPassword);
  if (!strength.valid) {
    throw new Error(strength.reason ?? "Master password does not meet strength requirements.");
  }

  const iterations = options?.iterations ?? DEFAULT_PBKDF2_ITERATIONS;
  assertValidIterations(iterations);

  const vaultId =
    options?.vaultId !== undefined ? options.vaultId.trim() : globalThis.crypto.randomUUID();
  assertNonEmptyId(vaultId, "vaultId");

  const keyfileInfo =
    options?.keyfileBytes !== undefined ? await hashKeyfile(options.keyfileBytes) : undefined;

  const salt = generateRandomBytes(SALT_BYTES);
  const recoverySalt = generateRandomBytes(SALT_BYTES);
  const rawDek = generateRandomBytes(DEK_BYTES);
  const recoveryBytes = generateRandomBytes(RECOVERY_KEY_BYTES);
  const recoveryKey = formatRecoveryKey(recoveryBytes);
  const recoverySecretBytes = textEncoder.encode(normalizeRecoveryKey(recoveryKey));
  const secretMaterial = buildSecretMaterial(masterPassword, keyfileInfo?.digestBytes);

  try {
    const [kek, recoveryKek, dek] = await Promise.all([
      deriveKek(secretMaterial, salt, iterations),
      deriveKek(recoverySecretBytes, recoverySalt, iterations),
      importNonExtractableDek(rawDek),
    ]);

    const [wrappedDek, recoveryWrappedDek, canary] = await Promise.all([
      encryptAesGcmBlob(kek, rawDek, buildDekAad(vaultId)),
      encryptAesGcmBlob(recoveryKek, rawDek, buildRecoveryAad(vaultId)),
      encryptAesGcmBlob(dek, textEncoder.encode(CANARY_PLAINTEXT), buildCanaryAad(vaultId)),
    ]);

    const meta: VaultCryptoMeta = {
      vaultId,
      kdf: VAULT_KDF_PBKDF2_SHA512,
      kdfIterations: iterations,
      saltBase64: bytesToBase64(salt),
      wrappedDek,
      recoverySaltBase64: bytesToBase64(recoverySalt),
      recoveryWrappedDek,
      canary,
      hasKeyfile: keyfileInfo !== undefined,
      ...(keyfileInfo !== undefined ? { keyfileFingerprint: keyfileInfo.fingerprint } : {}),
      schemaVersion: VAULT_CRYPTO_SCHEMA_VERSION,
    };

    return {
      meta,
      dek,
      recoveryKey,
    };
  } finally {
    rawDek.fill(0);
    secretMaterial.fill(0);
    recoveryBytes.fill(0);
    recoverySecretBytes.fill(0);
    keyfileInfo?.digestBytes.fill(0);
  }
}

export async function unlockVaultWithPassword(
  meta: VaultCryptoMeta,
  masterPassword: string,
  keyfileBytes?: Uint8Array,
): Promise<CryptoKey> {
  assertSecureCryptoContext();
  assertValidVaultCryptoMeta(meta);

  const keyfileInfo = await resolveUnlockKeyfile(meta, keyfileBytes);
  const salt = base64ToBytes(meta.saltBase64);
  const secretMaterial = buildSecretMaterial(masterPassword, keyfileInfo?.digestBytes);

  let rawDek: Uint8Array | undefined;
  try {
    const kek = await deriveKek(secretMaterial, salt, meta.kdfIterations);
    rawDek = await decryptAesGcmBlob(kek, meta.wrappedDek, buildDekAad(meta.vaultId));
    const dek = await importNonExtractableDek(rawDek);
    await verifyCanary(dek, meta.vaultId, meta.canary);
    return dek;
  } finally {
    rawDek?.fill(0);
    secretMaterial.fill(0);
    keyfileInfo?.digestBytes.fill(0);
  }
}

export async function unlockVaultWithRecoveryKey(
  meta: VaultCryptoMeta,
  recoveryKey: string,
): Promise<CryptoKey> {
  assertSecureCryptoContext();
  assertValidVaultCryptoMeta(meta);

  const normalizedRecoveryKey = normalizeRecoveryKey(recoveryKey);
  const recoverySalt = base64ToBytes(meta.recoverySaltBase64);
  const recoverySecretBytes = textEncoder.encode(normalizedRecoveryKey);

  let rawDek: Uint8Array | undefined;
  try {
    const recoveryKek = await deriveKek(recoverySecretBytes, recoverySalt, meta.kdfIterations);
    rawDek = await decryptAesGcmBlob(
      recoveryKek,
      meta.recoveryWrappedDek,
      buildRecoveryAad(meta.vaultId),
    );
    const dek = await importNonExtractableDek(rawDek);
    await verifyCanary(dek, meta.vaultId, meta.canary);
    return dek;
  } finally {
    rawDek?.fill(0);
    recoverySecretBytes.fill(0);
  }
}

export async function rewrapVaultDek(
  meta: VaultCryptoMeta,
  currentMasterPassword: string,
  newMasterPassword: string,
  options?: RewrapVaultDekOptions,
): Promise<VaultCryptoMeta> {
  assertSecureCryptoContext();
  assertValidVaultCryptoMeta(meta);

  const newStrength = validateMasterPasswordStrength(newMasterPassword);
  if (!newStrength.valid) {
    throw new Error(
      newStrength.reason ?? "New master password does not meet strength requirements.",
    );
  }

  const iterations = options?.iterations ?? meta.kdfIterations;
  assertValidIterations(iterations);

  const currentKeyfileInfo = await resolveUnlockKeyfile(meta, options?.currentKeyfileBytes);
  const newKeyfileInfo =
    options?.newKeyfileBytes !== undefined ? await hashKeyfile(options.newKeyfileBytes) : undefined;

  const currentSalt = base64ToBytes(meta.saltBase64);
  const currentSecretMaterial = buildSecretMaterial(
    currentMasterPassword,
    currentKeyfileInfo?.digestBytes,
  );
  const newSalt = generateRandomBytes(SALT_BYTES);
  const newSecretMaterial = buildSecretMaterial(newMasterPassword, newKeyfileInfo?.digestBytes);

  let rawDek: Uint8Array | undefined;
  try {
    const currentKek = await deriveKek(currentSecretMaterial, currentSalt, meta.kdfIterations);
    rawDek = await decryptAesGcmBlob(currentKek, meta.wrappedDek, buildDekAad(meta.vaultId));
    const dek = await importNonExtractableDek(rawDek);
    await verifyCanary(dek, meta.vaultId, meta.canary);

    const newKek = await deriveKek(newSecretMaterial, newSalt, iterations);
    const newWrappedDek = await encryptAesGcmBlob(newKek, rawDek, buildDekAad(meta.vaultId));

    return {
      vaultId: meta.vaultId,
      kdf: VAULT_KDF_PBKDF2_SHA512,
      kdfIterations: iterations,
      saltBase64: bytesToBase64(newSalt),
      wrappedDek: newWrappedDek,
      recoverySaltBase64: meta.recoverySaltBase64,
      recoveryWrappedDek: meta.recoveryWrappedDek,
      canary: meta.canary,
      hasKeyfile: newKeyfileInfo !== undefined,
      ...(newKeyfileInfo !== undefined ? { keyfileFingerprint: newKeyfileInfo.fingerprint } : {}),
      schemaVersion: meta.schemaVersion,
    };
  } finally {
    rawDek?.fill(0);
    currentSecretMaterial.fill(0);
    newSecretMaterial.fill(0);
    currentKeyfileInfo?.digestBytes.fill(0);
    newKeyfileInfo?.digestBytes.fill(0);
  }
}

export async function encryptVaultItemPayload<T>(
  dek: CryptoKey,
  vaultId: string,
  itemId: string,
  payload: T,
  schemaVersion = VAULT_CRYPTO_SCHEMA_VERSION,
): Promise<string> {
  assertNonEmptyId(vaultId, "vaultId");
  assertNonEmptyId(itemId, "itemId");
  if (!Number.isInteger(schemaVersion) || schemaVersion < 1) {
    throw new Error("schemaVersion must be a positive integer.");
  }

  const plaintext = textEncoder.encode(JSON.stringify(payload));
  return encryptAesGcmBlob(dek, plaintext, buildItemAad(vaultId, itemId, schemaVersion));
}

export async function decryptVaultItemPayload<T>(
  dek: CryptoKey,
  vaultId: string,
  itemId: string,
  encryptedBlob: string,
  schemaVersion = VAULT_CRYPTO_SCHEMA_VERSION,
): Promise<T> {
  assertNonEmptyId(vaultId, "vaultId");
  assertNonEmptyId(itemId, "itemId");
  if (!Number.isInteger(schemaVersion) || schemaVersion < 1) {
    throw new Error("schemaVersion must be a positive integer.");
  }

  const plaintext = await decryptAesGcmBlob(
    dek,
    encryptedBlob,
    buildItemAad(vaultId, itemId, schemaVersion),
  );
  const json = textDecoder.decode(plaintext);
  return JSON.parse(json) as T;
}
