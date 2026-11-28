import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  DEFAULT_VAULT_SHORTCUTS,
  formatShortcutFromEvent,
  isEditableTarget,
  matchesShortcut,
  type KeyboardEventLike,
} from "./vaultShortcuts";

function makeKeyEvent(
  key: string,
  modifiers: Partial<Omit<KeyboardEventLike, "key">> = {},
): KeyboardEventLike {
  return {
    key,
    ctrlKey: modifiers.ctrlKey ?? false,
    metaKey: modifiers.metaKey ?? false,
    altKey: modifiers.altKey ?? false,
    shiftKey: modifiers.shiftKey ?? false,
  };
}

describe("vaultShortcuts", () => {
  describe("DEFAULT_VAULT_SHORTCUTS", () => {
    it("exposes expected default shortcut bindings", () => {
      assert.deepEqual(DEFAULT_VAULT_SHORTCUTS, {
        lock: "Ctrl+Shift+L",
        copyUsername: "Ctrl+B",
        copyPassword: "Ctrl+C",
        copyTotp: "Ctrl+Shift+T",
        focusSearch: "/",
      });
    });
  });

  describe("formatShortcutFromEvent", () => {
    it("returns null for standalone modifier keys", () => {
      assert.equal(formatShortcutFromEvent(makeKeyEvent("Control", { ctrlKey: true })), null);
      assert.equal(formatShortcutFromEvent(makeKeyEvent("Shift", { shiftKey: true })), null);
      assert.equal(formatShortcutFromEvent(makeKeyEvent("Alt", { altKey: true })), null);
      assert.equal(formatShortcutFromEvent(makeKeyEvent("Meta", { metaKey: true })), null);
    });

    it("formats modifier combinations in canonical order with uppercased letters", () => {
      assert.equal(formatShortcutFromEvent(makeKeyEvent("b", { ctrlKey: true })), "Ctrl+B");
      assert.equal(
        formatShortcutFromEvent(makeKeyEvent("l", { ctrlKey: true, shiftKey: true })),
        "Ctrl+Shift+L",
      );
      assert.equal(
        formatShortcutFromEvent(makeKeyEvent("t", { metaKey: true, shiftKey: true })),
        "Ctrl+Shift+T",
      );
      assert.equal(formatShortcutFromEvent(makeKeyEvent("l", { altKey: true })), "Alt+L");
      assert.equal(
        formatShortcutFromEvent(makeKeyEvent("k", { ctrlKey: true, altKey: true, shiftKey: true })),
        "Ctrl+Alt+Shift+K",
      );
    });

    it("normalizes single symbols without spurious Shift modifier", () => {
      assert.equal(formatShortcutFromEvent(makeKeyEvent("/")), "/");
      assert.equal(formatShortcutFromEvent(makeKeyEvent("/", { shiftKey: true })), "/");
    });

    it("normalizes Space and named keys", () => {
      assert.equal(formatShortcutFromEvent(makeKeyEvent(" ", { ctrlKey: true })), "Ctrl+Space");
      assert.equal(formatShortcutFromEvent(makeKeyEvent("Escape")), "Escape");
      assert.equal(formatShortcutFromEvent(makeKeyEvent("Enter", { ctrlKey: true })), "Ctrl+Enter");
    });
  });

  describe("matchesShortcut", () => {
    it("matches Ctrl and Meta equivalently for cross-platform parity", () => {
      assert.equal(matchesShortcut(makeKeyEvent("b", { ctrlKey: true }), "Ctrl+B"), true);
      assert.equal(matchesShortcut(makeKeyEvent("b", { metaKey: true }), "Ctrl+B"), true);
      assert.equal(
        matchesShortcut(makeKeyEvent("L", { metaKey: true, shiftKey: true }), "Ctrl+Shift+L"),
        true,
      );
    });

    it("rejects mismatched modifiers or keys", () => {
      assert.equal(matchesShortcut(makeKeyEvent("b"), "Ctrl+B"), false);
      assert.equal(
        matchesShortcut(makeKeyEvent("b", { ctrlKey: true, shiftKey: true }), "Ctrl+B"),
        false,
      );
      assert.equal(
        matchesShortcut(makeKeyEvent("b", { ctrlKey: true, altKey: true }), "Ctrl+B"),
        false,
      );
      assert.equal(matchesShortcut(makeKeyEvent("c", { ctrlKey: true }), "Ctrl+B"), false);
    });

    it("matches single symbol bindings regardless of keyboard layout Shift state", () => {
      assert.equal(matchesShortcut(makeKeyEvent("/"), "/"), true);
      assert.equal(matchesShortcut(makeKeyEvent("/", { shiftKey: true }), "/"), true);
      assert.equal(matchesShortcut(makeKeyEvent("/", { ctrlKey: true }), "/"), false);
    });

    it("returns false for invalid or empty bindings and standalone modifiers", () => {
      assert.equal(matchesShortcut(makeKeyEvent("b", { ctrlKey: true }), ""), false);
      assert.equal(matchesShortcut(makeKeyEvent("b", { ctrlKey: true }), "   "), false);
      assert.equal(matchesShortcut(makeKeyEvent("b", { ctrlKey: true }), "Ctrl+"), false);
      assert.equal(matchesShortcut(makeKeyEvent("Control", { ctrlKey: true }), "Ctrl"), false);
    });
  });

  describe("isEditableTarget", () => {
    it("returns true for INPUT, TEXTAREA, SELECT, and contentEditable targets", () => {
      assert.equal(isEditableTarget({ tagName: "INPUT" } as unknown as EventTarget), true);
      assert.equal(isEditableTarget({ tagName: "textarea" } as unknown as EventTarget), true);
      assert.equal(isEditableTarget({ tagName: "SELECT" } as unknown as EventTarget), true);
      assert.equal(
        isEditableTarget({ tagName: "DIV", isContentEditable: true } as unknown as EventTarget),
        true,
      );
      assert.equal(
        isEditableTarget({
          tagName: "DIV",
          getAttribute: (name: string) => (name === "contenteditable" ? "true" : null),
        } as unknown as EventTarget),
        true,
      );
    });

    it("returns false for null and non-editable targets", () => {
      assert.equal(isEditableTarget(null), false);
      assert.equal(isEditableTarget({ tagName: "DIV" } as unknown as EventTarget), false);
      assert.equal(isEditableTarget({ tagName: "BUTTON" } as unknown as EventTarget), false);
    });
  });
});
