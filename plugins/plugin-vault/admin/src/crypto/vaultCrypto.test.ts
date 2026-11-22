import assert from "node:assert/strict";
import { before, describe, it } from "node:test";
import {
  DEFAULT_MAX_KEYFILE_BYTES,
  MIN_PBKDF2_ITERATIONS,
  VAULT_CRYPTO_SCHEMA_VERSION,
  VAULT_KDF_PBKDF2_SHA512,
  base64ToBytes,
  bytesToBase64,
  decryptVaultItemPayload,
  encryptVaultItemPayload,
  hashKeyfile,
  initializeVaultCrypto,
  normalizeMasterPassword,
  rewrapVaultDek,
  unlockVaultWithPassword,
  unlockVaultWithRecoveryKey,
  validateMasterPasswordStrength,
  type InitializedVaultCrypto,
  type VaultCryptoMeta,
} from "./vaultCrypto.js";

function tamperBlobCiphertext(blob: string): string {
  const parts = blob.split(":");
  assert.equal(parts.length, 3);
  const version = parts[0];
  const ivBase64 = parts[1];
  const cipherBase64 = parts[2];
  if (!version || !ivBase64 || !cipherBase64) {
    throw new Error("Invalid encrypted blob format");
  }

  const cipherBytes = base64ToBytes(cipherBase64);
  const firstByte = cipherBytes[0];
  assert.notEqual(firstByte, undefined);
  cipherBytes[0] = (firstByte ?? 0) ^ 0xff;
  return `${version}:${ivBase64}:${bytesToBase64(cipherBytes)}`;
}

describe("vaultCrypto", () => {
  const turkishPasswordNfc = "G\u00fc\u00e7l\u00fc\u015eifre2026!";
  const turkishPasswordNfd = "Gu\u0308c\u0327lu\u0308S\u0327ifre2026!";
  const keyfileBytes = new TextEncoder().encode("secret-keyfile-entropy-2026-vault");
  const wrongKeyfileBytes = new TextEncoder().encode("different-keyfile-entropy-2026");

  let sharedVault: InitializedVaultCrypto;
  let keyfileVault: InitializedVaultCrypto;

  before(async () => {
    sharedVault = await initializeVaultCrypto(turkishPasswordNfc, {
      vaultId: "vault-shared-test",
    });
    keyfileVault = await initializeVaultCrypto("StrongVaultPass2026!", {
      vaultId: "vault-keyfile-test",
      keyfileBytes,
    });
  });

  it("validates master password strength and NFKC normalization", () => {
    assert.equal(
      normalizeMasterPassword(turkishPasswordNfc),
      normalizeMasterPassword(turkishPasswordNfd),
    );

    const tooShort = validateMasterPasswordStrength("Short1!");
    assert.equal(tooShort.valid, false);
    assert.equal(tooShort.score, "weak");
    assert.ok(tooShort.reason);

    const fair = validateMasterPasswordStrength("abcdefghijkl");
    assert.equal(fair.valid, true);
    assert.equal(fair.score, "fair");

    const strongByClasses = validateMasterPasswordStrength(turkishPasswordNfc);
    assert.equal(strongByClasses.valid, true);
    assert.equal(strongByClasses.score, "strong");

    const strongByLength = validateMasterPasswordStrength("sixteencharacter");
    assert.equal(strongByLength.valid, true);
    assert.equal(strongByLength.score, "strong");
  });

  it("unlocks with NFD Turkish password when initialized with NFC", async () => {
    const unlockedDek = await unlockVaultWithPassword(sharedVault.meta, turkishPasswordNfd);
    assert.equal(unlockedDek.extractable, false);

    const encrypted = await encryptVaultItemPayload(
      sharedVault.dek,
      sharedVault.meta.vaultId,
      "item-unicode",
      { secret: "türkçe-gizli-veri" },
    );
    const decrypted = await decryptVaultItemPayload<{ secret: string }>(
      unlockedDek,
      sharedVault.meta.vaultId,
      "item-unicode",
      encrypted,
    );
    assert.deepEqual(decrypted, { secret: "türkçe-gizli-veri" });
  });

  it("fails closed on wrong master password", async () => {
    await assert.rejects(
      () => unlockVaultWithPassword(sharedVault.meta, "WrongMasterPassword2026!"),
      Error,
    );
  });

  it("enforces non-extractable DEK", async () => {
    assert.equal(sharedVault.dek.extractable, false);
    await assert.rejects(() => globalThis.crypto.subtle.exportKey("raw", sharedVault.dek), Error);
  });

  it("validates keyfile bounds and enforces keyfile presence and match", async () => {
    await assert.rejects(() => hashKeyfile(new Uint8Array(0)), /empty/i);
    await assert.rejects(
      () => hashKeyfile(new Uint8Array(DEFAULT_MAX_KEYFILE_BYTES + 1)),
      /maximum/i,
    );
    await assert.rejects(() => hashKeyfile(new Uint8Array(128), 64), /maximum/i);

    const info = await hashKeyfile(keyfileBytes);
    assert.equal(info.digestBytes.byteLength, 32);
    assert.equal(info.digestHex.length, 64);
    assert.match(info.fingerprint, /^[0-9A-F]{2}(:[0-9A-F]{2}){7}$/);
    assert.equal(keyfileVault.meta.hasKeyfile, true);
    assert.equal(keyfileVault.meta.keyfileFingerprint, info.fingerprint);

    await assert.rejects(
      () => unlockVaultWithPassword(keyfileVault.meta, "StrongVaultPass2026!"),
      /keyfile/i,
    );
    await assert.rejects(
      () => unlockVaultWithPassword(keyfileVault.meta, "StrongVaultPass2026!", wrongKeyfileBytes),
      /fingerprint|keyfile/i,
    );
    await assert.rejects(
      () => unlockVaultWithPassword(sharedVault.meta, turkishPasswordNfc, keyfileBytes),
      /keyfile/i,
    );

    const unlocked = await unlockVaultWithPassword(
      keyfileVault.meta,
      "StrongVaultPass2026!",
      keyfileBytes,
    );
    assert.equal(unlocked.extractable, false);
  });

  it("rejects KDF iteration downgrades fail-closed", async () => {
    await assert.rejects(
      () =>
        initializeVaultCrypto("ValidMasterPass2026!", {
          iterations: MIN_PBKDF2_ITERATIONS - 1,
        }),
      /iterations/i,
    );

    const downgradedMeta: VaultCryptoMeta = {
      ...sharedVault.meta,
      kdfIterations: 599_999,
    };
    await assert.rejects(
      () => unlockVaultWithPassword(downgradedMeta, turkishPasswordNfc),
      /iterations/i,
    );

    const severeDowngradeMeta: VaultCryptoMeta = {
      ...sharedVault.meta,
      kdfIterations: 100,
    };
    await assert.rejects(
      () => unlockVaultWithRecoveryKey(severeDowngradeMeta, sharedVault.recoveryKey),
      /iterations/i,
    );
  });

  it("fails closed when canary or wrappedDek is tampered", async () => {
    const tamperedCanaryMeta: VaultCryptoMeta = {
      ...sharedVault.meta,
      canary: tamperBlobCiphertext(sharedVault.meta.canary),
    };
    await assert.rejects(
      () => unlockVaultWithPassword(tamperedCanaryMeta, turkishPasswordNfc),
      Error,
    );

    const tamperedWrappedDekMeta: VaultCryptoMeta = {
      ...sharedVault.meta,
      wrappedDek: tamperBlobCiphertext(sharedVault.meta.wrappedDek),
    };
    await assert.rejects(
      () => unlockVaultWithPassword(tamperedWrappedDekMeta, turkishPasswordNfc),
      Error,
    );
  });

  it("prevents item blob swapping across itemId and vaultId via AAD", async () => {
    const payload = { username: "admin", token: "sk-live-secret-123" };
    const encrypted = await encryptVaultItemPayload(
      sharedVault.dek,
      sharedVault.meta.vaultId,
      "item-1",
      payload,
    );

    const decrypted = await decryptVaultItemPayload<typeof payload>(
      sharedVault.dek,
      sharedVault.meta.vaultId,
      "item-1",
      encrypted,
    );
    assert.deepEqual(decrypted, payload);

    await assert.rejects(
      () =>
        decryptVaultItemPayload<typeof payload>(
          sharedVault.dek,
          sharedVault.meta.vaultId,
          "item-2",
          encrypted,
        ),
      Error,
    );

    await assert.rejects(
      () =>
        decryptVaultItemPayload<typeof payload>(
          sharedVault.dek,
          "different-vault-id",
          "item-1",
          encrypted,
        ),
      Error,
    );
  });

  it("unlocks with recovery key and rejects wrong recovery key", async () => {
    assert.match(keyfileVault.recoveryKey, /^[0-9A-F]{8}(-[0-9A-F]{8}){7}$/);

    const recoveredDek = await unlockVaultWithRecoveryKey(
      keyfileVault.meta,
      keyfileVault.recoveryKey.toLowerCase().replaceAll("-", " "),
    );
    assert.equal(recoveredDek.extractable, false);

    const encrypted = await encryptVaultItemPayload(
      keyfileVault.dek,
      keyfileVault.meta.vaultId,
      "item-recovery",
      { note: "recoverable" },
    );
    const decrypted = await decryptVaultItemPayload<{ note: string }>(
      recoveredDek,
      keyfileVault.meta.vaultId,
      "item-recovery",
      encrypted,
    );
    assert.deepEqual(decrypted, { note: "recoverable" });

    const wrongRecoveryKey =
      "00000000-00000000-00000000-00000000-00000000-00000000-00000000-00000000";
    await assert.rejects(
      () => unlockVaultWithRecoveryKey(keyfileVault.meta, wrongRecoveryKey),
      Error,
    );
  });

  it("rewraps DEK with a new master password while preserving existing item decryption", async () => {
    const existingPayload = { apiKey: "existing-secret-before-rotation" };
    const existingBlob = await encryptVaultItemPayload(
      sharedVault.dek,
      sharedVault.meta.vaultId,
      "item-before-rewrap",
      existingPayload,
    );

    const newMasterPassword = "RotatedMasterPassword2026#";
    const rotatedMeta = await rewrapVaultDek(
      sharedVault.meta,
      turkishPasswordNfc,
      newMasterPassword,
    );

    assert.equal(rotatedMeta.vaultId, sharedVault.meta.vaultId);
    assert.equal(rotatedMeta.kdf, VAULT_KDF_PBKDF2_SHA512);
    assert.equal(rotatedMeta.schemaVersion, VAULT_CRYPTO_SCHEMA_VERSION);
    assert.equal(rotatedMeta.recoverySaltBase64, sharedVault.meta.recoverySaltBase64);
    assert.equal(rotatedMeta.recoveryWrappedDek, sharedVault.meta.recoveryWrappedDek);
    assert.equal(rotatedMeta.canary, sharedVault.meta.canary);
    assert.notEqual(rotatedMeta.saltBase64, sharedVault.meta.saltBase64);
    assert.notEqual(rotatedMeta.wrappedDek, sharedVault.meta.wrappedDek);

    await assert.rejects(() => unlockVaultWithPassword(rotatedMeta, turkishPasswordNfc), Error);

    const unlockedWithNewPassword = await unlockVaultWithPassword(rotatedMeta, newMasterPassword);
    const decryptedAfterRotation = await decryptVaultItemPayload<typeof existingPayload>(
      unlockedWithNewPassword,
      rotatedMeta.vaultId,
      "item-before-rewrap",
      existingBlob,
    );
    assert.deepEqual(decryptedAfterRotation, existingPayload);
  });
});
