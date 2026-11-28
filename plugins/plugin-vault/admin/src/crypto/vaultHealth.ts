export interface PasswordHealthItem {
  id: string;
  title: string;
  password: string;
  passwordChangedAt?: string | undefined;
  createdAt?: string | undefined;
}

export interface ReusedPasswordGroup {
  count: number;
  itemIds: string[];
}

export interface VaultHealthReport {
  total: number;
  weakIds: string[];
  reusedGroups: ReusedPasswordGroup[];
  staleIds: string[];
  score: number;
}

export interface BreachCheckResult {
  breached: boolean;
  count: number;
}

const MIN_STRONG_LENGTH = 12;
const MIN_CHARACTER_CLASSES = 2;
const MS_PER_DAY = 86_400_000;
const HIBP_RANGE_ENDPOINT = "https://api.pwnedpasswords.com/range/";

function countCharacterClasses(password: string): number {
  let classes = 0;
  if (/[a-z]/.test(password)) classes += 1;
  if (/[A-Z]/.test(password)) classes += 1;
  if (/[0-9]/.test(password)) classes += 1;
  if (/[^a-zA-Z0-9]/.test(password)) classes += 1;
  return classes;
}

function isWeakPassword(password: string): boolean {
  return (
    password.length < MIN_STRONG_LENGTH || countCharacterClasses(password) < MIN_CHARACTER_CLASSES
  );
}

/**
 * Analyzes decrypted password health entirely in memory.
 */
export function analyzeVaultHealth(
  items: PasswordHealthItem[],
  nowMs = Date.now(),
  staleDays = 365,
): VaultHealthReport {
  const total = items.length;
  if (total === 0) {
    return {
      total: 0,
      weakIds: [],
      reusedGroups: [],
      staleIds: [],
      score: 100,
    };
  }

  const weakIds: string[] = [];
  const staleIds: string[] = [];
  const passwordMap = new Map<string, string[]>();
  const staleThresholdMs = staleDays * MS_PER_DAY;

  for (const item of items) {
    if (isWeakPassword(item.password)) {
      weakIds.push(item.id);
    }

    if (item.password.length > 0) {
      const existing = passwordMap.get(item.password);
      if (existing) {
        existing.push(item.id);
      } else {
        passwordMap.set(item.password, [item.id]);
      }
    }

    const referenceDate = item.passwordChangedAt ?? item.createdAt;
    if (referenceDate) {
      const parsedMs = Date.parse(referenceDate);
      if (!Number.isNaN(parsedMs) && nowMs - parsedMs > staleThresholdMs) {
        staleIds.push(item.id);
      }
    }
  }

  const reusedGroups: ReusedPasswordGroup[] = [];
  let reusedItemCount = 0;
  for (const itemIds of passwordMap.values()) {
    if (itemIds.length >= 2) {
      reusedGroups.push({ count: itemIds.length, itemIds });
      reusedItemCount += itemIds.length;
    }
  }

  const weakPenalty = (weakIds.length / total) * 50;
  const reusedPenalty = (reusedItemCount / total) * 35;
  const stalePenalty = (staleIds.length / total) * 15;
  const score = Math.max(
    0,
    Math.min(100, Math.round(100 - weakPenalty - reusedPenalty - stalePenalty)),
  );

  return {
    total,
    weakIds,
    reusedGroups,
    staleIds,
    score,
  };
}

/**
 * Computes an uppercase hexadecimal SHA-1 digest using WebCrypto.
 */
export async function sha1HexUppercase(text: string): Promise<string> {
  const encoded = new TextEncoder().encode(text);
  const digest = await globalThis.crypto.subtle.digest("SHA-1", encoded);
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0"))
    .join("")
    .toUpperCase();
}

/**
 * Checks whether a password appears in known breaches using the HIBP k-Anonymity range API.
 * Only the 5-character SHA-1 prefix is transmitted; matching occurs locally.
 */
export async function checkPasswordBreachKAnonymity(
  password: string,
  fetchImpl: typeof fetch = globalThis.fetch,
): Promise<BreachCheckResult> {
  if (password.length === 0) {
    return { breached: false, count: 0 };
  }

  const fullHash = await sha1HexUppercase(password);
  const prefix = fullHash.slice(0, 5);
  const suffix = fullHash.slice(5);

  const response = await fetchImpl(`${HIBP_RANGE_ENDPOINT}${prefix}`, {
    method: "GET",
    headers: {
      "Add-Padding": "true",
    },
  });

  if (!response.ok) {
    throw new Error(`HIBP range request failed with status ${response.status}`);
  }

  const body = await response.text();
  const lines = body.split(/\r?\n/);

  for (const line of lines) {
    const separatorIndex = line.indexOf(":");
    if (separatorIndex === -1) {
      continue;
    }

    const candidateSuffix = line.slice(0, separatorIndex).trim().toUpperCase();
    if (candidateSuffix === suffix) {
      const count = Number.parseInt(line.slice(separatorIndex + 1).trim(), 10);
      if (Number.isFinite(count) && count > 0) {
        return { breached: true, count };
      }
      return { breached: false, count: 0 };
    }
  }

  return { breached: false, count: 0 };
}
