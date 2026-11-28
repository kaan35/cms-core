import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { VAULT_KDF_PBKDF2_SHA512 } from "./vaultCrypto.js";
import {
  VaultLockController,
  detectCursorRollback,
  verifyVaultManifest,
  type VaultLockReason,
  type VaultManifestPayload,
} from "./vaultRuntime.js";
import {
  createVaultStorage,
  type CachedEncryptedVaultItem,
  type CachedVaultMeta,
  type PendingVaultMutation,
} from "./vaultStorage.js";

describe("vaultStorage (memory fallback)", () => {
  it("persists encrypted meta, items, syncState, outbox, and clears all", async () => {
    const storage = createVaultStorage("owner-test-1");
    await storage.clearAll();

    assert.equal(await storage.getMeta(), null);
    assert.deepEqual(await storage.getAllItems(), []);
    assert.deepEqual(await storage.getSyncState(), { highestCursor: 0, manifestBlob: null });
    assert.deepEqual(await storage.getOutbox(), []);

    const meta: CachedVaultMeta = {
      vaultId: "vault-1",
      kdf: VAULT_KDF_PBKDF2_SHA512,
      kdfIterations: 600_000,
      saltBase64: "AAAAAAAAAAAAAAAAAAAAAA==",
      wrappedDek: "v1:iv:cipher",
      recoverySaltBase64: "BBBBBBBBBBBBBBBBBBBBBB==",
      recoveryWrappedDek: "v1:iv:recoverycipher",
      canary: "v1:iv:canary",
      hasKeyfile: false,
      schemaVersion: 1,
      metaRevision: 2,
    };
    await storage.setMeta(meta);
    assert.deepEqual(await storage.getMeta(), meta);

    const item1: CachedEncryptedVaultItem = {
      id: "item-1",
      encryptedBlob: "v1:iv1:cipher1",
      schemaVersion: 1,
      revision: 1,
      syncCursor: 10,
      status: "active",
      updatedAt: "2026-11-22T10:00:00.000Z",
    };
    const item2: CachedEncryptedVaultItem = {
      id: "item-2",
      encryptedBlob: "v1:iv2:cipher2",
      schemaVersion: 1,
      revision: 3,
      syncCursor: 11,
      status: "trashed",
      trashedAt: "2026-11-22T10:05:00.000Z",
      updatedAt: "2026-11-22T10:05:00.000Z",
    };
    await storage.upsertItems([item1, item2]);

    const storedItems = await storage.getAllItems();
    assert.equal(storedItems.length, 2);
    assert.deepEqual(
      storedItems.find((entry) => entry.id === "item-1"),
      item1,
    );
    assert.deepEqual(
      storedItems.find((entry) => entry.id === "item-2"),
      item2,
    );

    await storage.setSyncState({ highestCursor: 11, manifestBlob: "v1:ivm:manifest" });
    assert.deepEqual(await storage.getSyncState(), {
      highestCursor: 11,
      manifestBlob: "v1:ivm:manifest",
    });

    const mutation: PendingVaultMutation = {
      clientMutationId: "mut-1",
      type: "update",
      itemId: "item-1",
      encryptedBlob: "v1:iv3:cipher3",
      expectedRevision: 1,
      createdAt: "2026-11-22T10:10:00.000Z",
    };
    await storage.enqueueOutbox(mutation);
    assert.deepEqual(await storage.getOutbox(), [mutation]);

    await storage.removeOutbox("mut-1");
    assert.deepEqual(await storage.getOutbox(), []);

    await storage.enqueueOutbox(mutation);
    await storage.clearAll();
    assert.equal(await storage.getMeta(), null);
    assert.deepEqual(await storage.getAllItems(), []);
    assert.deepEqual(await storage.getSyncState(), { highestCursor: 0, manifestBlob: null });
    assert.deepEqual(await storage.getOutbox(), []);
  });
});

describe("vaultRuntime integrity checks", () => {
  it("detects cursor rollback when server cursor is behind local highest cursor", () => {
    assert.equal(detectCursorRollback(15, 14), true);
    assert.equal(detectCursorRollback(15, 0), true);
    assert.equal(detectCursorRollback(15, 15), false);
    assert.equal(detectCursorRollback(15, 22), false);
    assert.equal(detectCursorRollback(0, 0), false);
  });

  it("verifies vault manifest and detects missing or mismatched items", () => {
    const manifest: VaultManifestPayload = {
      items: {
        "item-a": 2,
        "item-b": 5,
        "item-c": 1,
      },
      updatedAt: "2026-11-22T12:00:00.000Z",
    };

    const validResult = verifyVaultManifest(
      [
        { id: "item-a", revision: 2, status: "active" },
        { id: "item-b", revision: 5, status: "trashed" },
        { id: "item-c", revision: 1, status: "active" },
      ],
      manifest,
    );
    assert.deepEqual(validResult, { valid: true, missingIds: [], mismatchedIds: [] });

    const omittedResult = verifyVaultManifest(
      [
        { id: "item-a", revision: 2, status: "active" },
        { id: "item-c", revision: 1, status: "deleted" },
      ],
      manifest,
    );
    assert.equal(omittedResult.valid, false);
    assert.deepEqual(omittedResult.missingIds, ["item-b", "item-c"]);
    assert.deepEqual(omittedResult.mismatchedIds, []);

    const staleResult = verifyVaultManifest(
      [
        { id: "item-a", revision: 1, status: "active" },
        { id: "item-b", revision: 5, status: "active" },
        { id: "item-c", revision: 1, status: "active" },
      ],
      manifest,
    );
    assert.equal(staleResult.valid, false);
    assert.deepEqual(staleResult.missingIds, []);
    assert.deepEqual(staleResult.mismatchedIds, ["item-a"]);
  });
});

describe("VaultLockController", () => {
  it("triggers onLock after idle timeout", async () => {
    const reasons: VaultLockReason[] = [];
    const controller = new VaultLockController({
      autoLockMs: 25,
      onLock: (reason) => {
        reasons.push(reason);
      },
    });

    controller.start();
    await new Promise((resolve) => setTimeout(resolve, 60));
    controller.stop();

    assert.deepEqual(reasons, ["idle"]);
  });

  it("cancels idle timer cleanly on stop", async () => {
    const reasons: VaultLockReason[] = [];
    const controller = new VaultLockController({
      autoLockMs: 30,
      onLock: (reason) => {
        reasons.push(reason);
      },
    });

    controller.start();
    await new Promise((resolve) => setTimeout(resolve, 10));
    controller.stop();
    await new Promise((resolve) => setTimeout(resolve, 50));

    assert.deepEqual(reasons, []);
  });

  it("triggers onLock on window blur only when lockOnWindowBlur is enabled", () => {
    const originalWindow = globalThis.window;
    const listeners = new Map<string, Set<EventListenerOrEventListenerObject>>();
    const mockWindow = {
      addEventListener: (type: string, listener: EventListenerOrEventListenerObject) => {
        const set = listeners.get(type) ?? new Set();
        set.add(listener);
        listeners.set(type, set);
      },
      removeEventListener: (type: string, listener: EventListenerOrEventListenerObject) => {
        listeners.get(type)?.delete(listener);
      },
    };
    const dispatchBlur = () => {
      for (const listener of listeners.get("blur") ?? []) {
        if (typeof listener === "function") {
          listener(new Event("blur"));
        } else {
          listener.handleEvent(new Event("blur"));
        }
      }
    };

    (globalThis as { window?: unknown }).window = mockWindow;
    try {
      const disabledReasons: VaultLockReason[] = [];
      const disabledController = new VaultLockController({
        autoLockMs: 0,
        lockOnWindowBlur: false,
        onLock: (reason) => {
          disabledReasons.push(reason);
        },
      });
      disabledController.start();
      dispatchBlur();
      disabledController.stop();
      assert.deepEqual(disabledReasons, []);

      const enabledReasons: VaultLockReason[] = [];
      const enabledController = new VaultLockController({
        autoLockMs: 0,
        lockOnWindowBlur: true,
        onLock: (reason) => {
          enabledReasons.push(reason);
        },
      });
      enabledController.start();
      dispatchBlur();
      enabledController.stop();
      assert.deepEqual(enabledReasons, ["window_blur"]);
    } finally {
      if (originalWindow === undefined) {
        delete (globalThis as { window?: unknown }).window;
      } else {
        (globalThis as { window?: unknown }).window = originalWindow;
      }
    }
  });
});
