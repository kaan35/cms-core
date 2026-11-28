"use client";

import { registerLogoutCleanup, useAuth } from "@cms/admin-shell";
import * as React from "react";
import { broadcastVaultLock } from "../crypto/vaultRuntime";
import { purgeAllVaultStorage } from "../crypto/vaultStorage";
import { lockVaultSession } from "./vaultSessionStore";

export function VaultSessionCleanup() {
  const { isAuthenticated, isLoading } = useAuth();
  const wasAuthenticatedRef = React.useRef(false);

  React.useEffect(() => {
    if (isAuthenticated) {
      wasAuthenticatedRef.current = true;
      return;
    }
    if (wasAuthenticatedRef.current && !isLoading) {
      wasAuthenticatedRef.current = false;
      lockVaultSession(false);
      broadcastVaultLock();
      void purgeAllVaultStorage();
    }
  }, [isAuthenticated, isLoading]);

  React.useEffect(() => {
    return registerLogoutCleanup(async () => {
      lockVaultSession(false);
      broadcastVaultLock();
      await purgeAllVaultStorage();
    });
  }, []);

  return null;
}
