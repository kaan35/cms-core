"use client";

import { toast } from "@cms/admin-shell";
import * as React from "react";
import { isEditableTarget, matchesShortcut, type VaultShortcuts } from "../crypto/vaultShortcuts";
import { generateTotpCode } from "../crypto/vaultTotp";
import type { DecryptedVaultItem } from "./useVault";

export interface UseVaultShortcutsOptions {
  enabled: boolean;
  shortcuts: VaultShortcuts;
  visibleItems: DecryptedVaultItem[];
  selectedItemId: string | null;
  onSelectItem: (id: string | null) => void;
  onLockVault: () => void;
  onCopySecret: (secret: string, label: string) => Promise<void>;
  searchWrapperRef: React.RefObject<HTMLDivElement | null>;
}

export function useVaultShortcuts({
  enabled,
  shortcuts,
  visibleItems,
  selectedItemId,
  onSelectItem,
  onLockVault,
  onCopySecret,
  searchWrapperRef,
}: UseVaultShortcutsOptions) {
  React.useEffect(() => {
    if (visibleItems.length === 0) {
      if (selectedItemId !== null) onSelectItem(null);
      return;
    }
    const stillVisible = visibleItems.some((item) => item.id === selectedItemId);
    if (!stillVisible) {
      const firstItem = visibleItems[0];
      if (firstItem) onSelectItem(firstItem.id);
    }
  }, [visibleItems, selectedItemId, onSelectItem]);

  React.useEffect(() => {
    if (!enabled) return;

    const handleKeyDown = (event: KeyboardEvent) => {
      if (isEditableTarget(event.target)) {
        if (event.key === "Escape" && document.activeElement instanceof HTMLElement) {
          document.activeElement.blur();
        }
        return;
      }

      if (event.key === "ArrowDown" || event.key === "ArrowUp") {
        if (visibleItems.length === 0) return;
        event.preventDefault();
        const currentIndex = visibleItems.findIndex((item) => item.id === selectedItemId);
        const delta = event.key === "ArrowDown" ? 1 : -1;
        const nextIndex =
          currentIndex === -1
            ? 0
            : (currentIndex + delta + visibleItems.length) % visibleItems.length;
        const nextItem = visibleItems[nextIndex];
        if (nextItem) onSelectItem(nextItem.id);
        return;
      }

      if (matchesShortcut(event, shortcuts.lock)) {
        event.preventDefault();
        onLockVault();
        return;
      }

      if (matchesShortcut(event, shortcuts.focusSearch)) {
        event.preventDefault();
        const input = searchWrapperRef.current?.querySelector("input");
        if (input instanceof HTMLInputElement) {
          input.focus();
          input.select();
        }
        return;
      }

      const selected = visibleItems.find((item) => item.id === selectedItemId) ?? null;
      if (!selected) return;

      if (matchesShortcut(event, shortcuts.copyUsername)) {
        if (selected.payload.username) {
          event.preventDefault();
          void onCopySecret(selected.payload.username, "Username");
        }
        return;
      }

      if (matchesShortcut(event, shortcuts.copyPassword)) {
        const activeSelection = window.getSelection()?.toString() ?? "";
        if (activeSelection.length === 0) {
          event.preventDefault();
          void onCopySecret(selected.payload.password, "Password");
        }
        return;
      }

      if (matchesShortcut(event, shortcuts.copyTotp) && selected.payload.totpSecret) {
        event.preventDefault();
        void generateTotpCode(selected.payload.totpSecret)
          .then(({ code }) => onCopySecret(code, "TOTP code"))
          .catch(() => {
            toast.error("Invalid TOTP secret.");
          });
      }
    };

    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [
    enabled,
    shortcuts,
    visibleItems,
    selectedItemId,
    onSelectItem,
    onLockVault,
    onCopySecret,
    searchWrapperRef,
  ]);
}
