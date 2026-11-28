export const VAULT_LOCK_CHANNEL_NAME = "cms-vault-lock";
export const VAULT_SETTINGS_CHANNEL_NAME = "cms-vault-settings";

export function broadcastVaultLock(channelName = VAULT_LOCK_CHANNEL_NAME): void {
  if (typeof BroadcastChannel === "undefined") {
    return;
  }
  try {
    const channel = new BroadcastChannel(channelName);
    channel.postMessage({ type: "lock" });
    channel.close();
  } catch {
    // Ignore BroadcastChannel errors in restricted environments
  }
}
const DEFAULT_AUTO_LOCK_MINUTES = 15;
const MS_PER_MINUTE = 60_000;
const MS_PER_SECOND = 1_000;
const ACTIVITY_EVENTS = ["pointerdown", "keydown", "mousemove", "touchstart"] as const;

export interface DecryptedVaultPasswordHistoryEntry {
  password: string;
  changedAt: string;
}

export interface DecryptedVaultItemPayload {
  title: string;
  username: string;
  password: string;
  url: string;
  category: string;
  notes: string;
  tags: string[];
  totpSecret?: string | undefined;
  passwordChangedAt?: string | undefined;
  passwordHistory?: DecryptedVaultPasswordHistoryEntry[] | undefined;
}

export interface VaultManifestPayload {
  items: Record<string, number>;
  updatedAt: string;
}

export interface ManifestVerificationItem {
  id: string;
  revision: number;
  status: string;
}

export interface ManifestVerificationResult {
  valid: boolean;
  missingIds: string[];
  mismatchedIds: string[];
}

export type VaultLockReason = "idle" | "tab_hidden" | "window_blur" | "broadcast" | "manual";

export interface VaultLockControllerOptions {
  autoLockMinutes?: number | undefined;
  autoLockMs?: number | undefined;
  lockOnTabHide?: boolean | undefined;
  lockOnWindowBlur?: boolean | undefined;
  channelName?: string | undefined;
  onLock: (reason: VaultLockReason) => void;
}

interface LockBroadcastMessage {
  type: "lock";
}

function isLockBroadcastMessage(value: unknown): value is LockBroadcastMessage {
  return (
    typeof value === "object" &&
    value !== null &&
    "type" in value &&
    (value as { type: unknown }).type === "lock"
  );
}

export function verifyVaultManifest(
  items: ManifestVerificationItem[],
  manifest: VaultManifestPayload,
): ManifestVerificationResult {
  const byId = new Map<string, ManifestVerificationItem>();
  for (const item of items) {
    byId.set(item.id, item);
  }

  const missingIds: string[] = [];
  const mismatchedIds: string[] = [];

  for (const [itemId, expectedRevision] of Object.entries(manifest.items)) {
    const item = byId.get(itemId);
    if (item === undefined || item.status === "deleted") {
      missingIds.push(itemId);
      continue;
    }
    if (item.revision !== expectedRevision) {
      mismatchedIds.push(itemId);
    }
  }

  return {
    valid: missingIds.length === 0 && mismatchedIds.length === 0,
    missingIds,
    mismatchedIds,
  };
}

export function detectCursorRollback(
  localHighestCursor: number,
  serverLatestCursor: number,
): boolean {
  return serverLatestCursor < localHighestCursor;
}

export class VaultLockController {
  private readonly idleTimeoutMs: number;
  private readonly lockOnTabHide: boolean;
  private readonly lockOnWindowBlur: boolean;
  private readonly channelName: string;
  private readonly onLock: (reason: VaultLockReason) => void;

  private idleTimer: ReturnType<typeof setTimeout> | null = null;
  private channel: BroadcastChannel | null = null;
  private started = false;
  private isUnloading = false;

  private readonly handleActivity = (): void => {
    this.touch();
  };

  private readonly handlePageUnload = (): void => {
    this.isUnloading = true;
  };

  private readonly handleVisibilityChange = (): void => {
    if (
      this.started &&
      !this.isUnloading &&
      this.lockOnTabHide &&
      typeof document !== "undefined" &&
      document.visibilityState === "hidden"
    ) {
      this.triggerLock("tab_hidden");
    }
  };

  private readonly handleWindowBlur = (): void => {
    if (this.started && !this.isUnloading && this.lockOnWindowBlur) {
      this.triggerLock("window_blur");
    }
  };

  private readonly handleBroadcastMessage = (event: MessageEvent<unknown>): void => {
    if (this.started && isLockBroadcastMessage(event.data)) {
      this.triggerLock("broadcast");
    }
  };

  constructor(options: VaultLockControllerOptions) {
    const configuredMinutes = options.autoLockMinutes ?? DEFAULT_AUTO_LOCK_MINUTES;
    const resolvedMs =
      options.autoLockMs !== undefined
        ? options.autoLockMs
        : configuredMinutes > 0
          ? configuredMinutes * MS_PER_MINUTE
          : 0;

    this.idleTimeoutMs = resolvedMs > 0 ? resolvedMs : 0;
    this.lockOnTabHide = options.lockOnTabHide ?? false;
    this.lockOnWindowBlur = options.lockOnWindowBlur ?? false;
    this.channelName = options.channelName ?? VAULT_LOCK_CHANNEL_NAME;
    this.onLock = options.onLock;
  }

  start(): void {
    if (this.started) {
      return;
    }
    this.started = true;
    this.isUnloading = false;
    this.scheduleIdleTimer();

    if (typeof window !== "undefined") {
      for (const eventName of ACTIVITY_EVENTS) {
        window.addEventListener(eventName, this.handleActivity, { passive: true });
      }
      window.addEventListener("beforeunload", this.handlePageUnload);
      window.addEventListener("pagehide", this.handlePageUnload);
      if (this.lockOnWindowBlur) {
        window.addEventListener("blur", this.handleWindowBlur);
      }
    }

    if (this.lockOnTabHide && typeof document !== "undefined") {
      document.addEventListener("visibilitychange", this.handleVisibilityChange);
    }

    if (typeof BroadcastChannel !== "undefined") {
      try {
        this.channel = new BroadcastChannel(this.channelName);
        this.channel.addEventListener("message", this.handleBroadcastMessage);
      } catch {
        this.channel = null;
      }
    }
  }

  touch(): void {
    if (!this.started) {
      return;
    }
    this.scheduleIdleTimer();
  }

  lockAllTabs(): void {
    if (this.channel !== null) {
      try {
        this.channel.postMessage({ type: "lock" } satisfies LockBroadcastMessage);
      } catch {
        // Ignore closed or restricted channel errors
      }
    }
    this.triggerLock("manual");
  }

  stop(): void {
    if (!this.started) {
      return;
    }
    this.started = false;
    this.clearIdleTimer();

    if (typeof window !== "undefined") {
      for (const eventName of ACTIVITY_EVENTS) {
        window.removeEventListener(eventName, this.handleActivity);
      }
      window.removeEventListener("beforeunload", this.handlePageUnload);
      window.removeEventListener("pagehide", this.handlePageUnload);
      window.removeEventListener("blur", this.handleWindowBlur);
    }

    if (typeof document !== "undefined") {
      document.removeEventListener("visibilitychange", this.handleVisibilityChange);
    }

    if (this.channel !== null) {
      this.channel.removeEventListener("message", this.handleBroadcastMessage);
      this.channel.close();
      this.channel = null;
    }
  }

  private scheduleIdleTimer(): void {
    this.clearIdleTimer();
    if (this.idleTimeoutMs <= 0) {
      return;
    }
    this.idleTimer = setTimeout(() => {
      this.idleTimer = null;
      if (this.started) {
        this.triggerLock("idle");
      }
    }, this.idleTimeoutMs);
  }

  private clearIdleTimer(): void {
    if (this.idleTimer !== null) {
      clearTimeout(this.idleTimer);
      this.idleTimer = null;
    }
  }

  private triggerLock(reason: VaultLockReason): void {
    this.clearIdleTimer();
    this.onLock(reason);
  }
}

export async function copySecretWithAutoClear(
  secret: string,
  clearAfterSeconds: number,
  onCleared?: () => void,
): Promise<() => void> {
  if (
    typeof navigator === "undefined" ||
    typeof navigator.clipboard === "undefined" ||
    typeof navigator.clipboard.writeText !== "function"
  ) {
    throw new Error("Clipboard API is unavailable in this browser context.");
  }

  await navigator.clipboard.writeText(secret);

  const delayMs = Math.max(1, clearAfterSeconds) * MS_PER_SECOND;
  let cancelled = false;

  const timerId = setTimeout(() => {
    if (cancelled) {
      return;
    }
    void (async () => {
      try {
        if (typeof navigator.clipboard.readText === "function") {
          try {
            const current = await navigator.clipboard.readText();
            if (current === secret) {
              await navigator.clipboard.writeText("");
            }
          } catch {
            await navigator.clipboard.writeText("");
          }
        } else {
          await navigator.clipboard.writeText("");
        }
      } catch {
        // Best-effort clipboard clear may fail when tab is unfocused
      } finally {
        if (!cancelled) {
          onCleared?.();
        }
      }
    })();
  }, delayMs);

  return () => {
    cancelled = true;
    clearTimeout(timerId);
  };
}
