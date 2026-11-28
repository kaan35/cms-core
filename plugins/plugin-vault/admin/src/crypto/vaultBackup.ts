import {
  MIN_PBKDF2_ITERATIONS,
  assertSecureCryptoContext,
  base64ToBytes,
  bytesToBase64,
  deriveKek,
  normalizeMasterPassword,
} from "./vaultCrypto";

export const MAX_BACKUP_IMPORT_BYTES = 10_485_760;
export const MAX_BACKUP_PBKDF2_ITERATIONS = 5_000_000;

const CMS_VAULT_BACKUP_FORMAT = "cms-vault-backup" as const;
const CMS_VAULT_BACKUP_VERSION = 1 as const;
const CMS_VAULT_BACKUP_KDF = "pbkdf2-sha512" as const;
const CMS_VAULT_BACKUP_AAD = "cms-vault-backup:v1";
const MIN_BACKUP_PASSPHRASE_LENGTH = 12;
const BACKUP_SALT_BYTES = 32;
const MIN_BACKUP_SALT_BYTES = 16;
const BACKUP_IV_BYTES = 12;
const AES_GCM_TAG_BITS = 128;
const AES_GCM_TAG_BYTES = AES_GCM_TAG_BITS / 8;

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder("utf-8", { fatal: true });

export interface VaultPasswordHistoryEntry {
  password: string;
  changedAt: string;
}

export interface VaultBackupItem {
  id: string;
  title: string;
  username: string;
  password: string;
  url: string;
  category: string;
  notes: string;
  tags: string[];
  totpSecret?: string | undefined;
  passwordChangedAt?: string | undefined;
  passwordHistory?: VaultPasswordHistoryEntry[] | undefined;
}

export interface CmsVaultBackupFile {
  format: typeof CMS_VAULT_BACKUP_FORMAT;
  version: typeof CMS_VAULT_BACKUP_VERSION;
  kdf: typeof CMS_VAULT_BACKUP_KDF;
  kdfIterations: number;
  saltBase64: string;
  ivBase64: string;
  ciphertextBase64: string;
  createdAt: string;
}

export interface KeePassImportResult {
  items: VaultBackupItem[];
  warnings: string[];
}

export interface ImportDuplicateConflict {
  incoming: VaultBackupItem;
  existing: VaultBackupItem;
}

export interface ImportDuplicatePreview {
  newItems: VaultBackupItem[];
  duplicates: VaultBackupItem[];
  conflicts: ImportDuplicateConflict[];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function assertWithinMaxImportBytes(raw: string, label: string): void {
  if (raw.length > MAX_BACKUP_IMPORT_BYTES) {
    throw new Error(`${label} exceeds maximum allowed size of ${MAX_BACKUP_IMPORT_BYTES} bytes.`);
  }
  const byteLength = textEncoder.encode(raw).byteLength;
  if (byteLength > MAX_BACKUP_IMPORT_BYTES) {
    throw new Error(`${label} exceeds maximum allowed size of ${MAX_BACKUP_IMPORT_BYTES} bytes.`);
  }
}

function assertValidBackupIterations(iterations: number): void {
  if (
    !Number.isInteger(iterations) ||
    iterations < MIN_PBKDF2_ITERATIONS ||
    iterations > MAX_BACKUP_PBKDF2_ITERATIONS
  ) {
    throw new Error(
      `PBKDF2 iterations must be an integer between ${MIN_PBKDF2_ITERATIONS} and ${MAX_BACKUP_PBKDF2_ITERATIONS}.`,
    );
  }
}

function generateRandomBytes(length: number): Uint8Array<ArrayBuffer> {
  assertSecureCryptoContext();
  const bytes = new Uint8Array(length);
  globalThis.crypto.getRandomValues(bytes);
  return bytes;
}

function parseValidatedBackupItem(raw: unknown, index: number): VaultBackupItem {
  if (!isRecord(raw)) {
    throw new Error(`Invalid backup item at index ${index}.`);
  }

  const id = typeof raw["id"] === "string" ? raw["id"] : "";
  const title = typeof raw["title"] === "string" ? raw["title"] : "";
  const username = typeof raw["username"] === "string" ? raw["username"] : "";
  const password = typeof raw["password"] === "string" ? raw["password"] : "";
  const url = typeof raw["url"] === "string" ? raw["url"] : "";
  const category = typeof raw["category"] === "string" ? raw["category"] : "";
  const notes = typeof raw["notes"] === "string" ? raw["notes"] : "";

  if (typeof raw["id"] !== "string" || typeof raw["title"] !== "string") {
    throw new Error(`Backup item at index ${index} is missing required string fields.`);
  }

  const rawTags = raw["tags"];
  if (rawTags !== undefined && !Array.isArray(rawTags)) {
    throw new Error(`Backup item at index ${index} has invalid tags.`);
  }
  const tags: string[] = [];
  if (Array.isArray(rawTags)) {
    for (const tag of rawTags) {
      if (typeof tag !== "string") {
        throw new Error(`Backup item at index ${index} contains a non-string tag.`);
      }
      tags.push(tag);
    }
  }

  const rawTotp = raw["totpSecret"];
  if (rawTotp !== undefined && typeof rawTotp !== "string") {
    throw new Error(`Backup item at index ${index} has invalid totpSecret.`);
  }

  const rawPasswordChangedAt = raw["passwordChangedAt"];
  if (rawPasswordChangedAt !== undefined && typeof rawPasswordChangedAt !== "string") {
    throw new Error(`Backup item at index ${index} has invalid passwordChangedAt.`);
  }

  const rawHistory = raw["passwordHistory"];
  let passwordHistory: VaultPasswordHistoryEntry[] | undefined;
  if (rawHistory !== undefined) {
    if (!Array.isArray(rawHistory)) {
      throw new Error(`Backup item at index ${index} has invalid passwordHistory.`);
    }
    const parsedHistory: VaultPasswordHistoryEntry[] = [];
    for (const entry of rawHistory) {
      if (
        !isRecord(entry) ||
        typeof entry["password"] !== "string" ||
        typeof entry["changedAt"] !== "string"
      ) {
        throw new Error(`Backup item at index ${index} has malformed passwordHistory entry.`);
      }
      parsedHistory.push({
        password: entry["password"],
        changedAt: entry["changedAt"],
      });
    }
    passwordHistory = parsedHistory;
  }

  return {
    id,
    title,
    username,
    password,
    url,
    category,
    notes,
    tags,
    ...(rawTotp !== undefined ? { totpSecret: rawTotp } : {}),
    ...(rawPasswordChangedAt !== undefined ? { passwordChangedAt: rawPasswordChangedAt } : {}),
    ...(passwordHistory !== undefined ? { passwordHistory } : {}),
  };
}

export async function exportEncryptedCmsVaultBackup(
  items: VaultBackupItem[],
  passphrase: string,
  iterations = MIN_PBKDF2_ITERATIONS,
): Promise<string> {
  const subtle = assertSecureCryptoContext();
  assertValidBackupIterations(iterations);

  const normalizedPassphrase = normalizeMasterPassword(passphrase);
  if (normalizedPassphrase.length < MIN_BACKUP_PASSPHRASE_LENGTH) {
    throw new Error(
      `Backup passphrase must be at least ${MIN_BACKUP_PASSPHRASE_LENGTH} characters long.`,
    );
  }

  const salt = generateRandomBytes(BACKUP_SALT_BYTES);
  const iv = generateRandomBytes(BACKUP_IV_BYTES);
  const secretBytes = textEncoder.encode(normalizedPassphrase);

  try {
    const key = await deriveKek(secretBytes, salt, iterations);
    const plaintext = textEncoder.encode(JSON.stringify({ items }));
    const additionalData = textEncoder.encode(CMS_VAULT_BACKUP_AAD);

    const cipherBuffer = await subtle.encrypt(
      {
        name: "AES-GCM",
        iv,
        additionalData,
        tagLength: AES_GCM_TAG_BITS,
      },
      key,
      plaintext,
    );

    const backupFile: CmsVaultBackupFile = {
      format: CMS_VAULT_BACKUP_FORMAT,
      version: CMS_VAULT_BACKUP_VERSION,
      kdf: CMS_VAULT_BACKUP_KDF,
      kdfIterations: iterations,
      saltBase64: bytesToBase64(salt),
      ivBase64: bytesToBase64(iv),
      ciphertextBase64: bytesToBase64(new Uint8Array(cipherBuffer)),
      createdAt: new Date().toISOString(),
    };

    return JSON.stringify(backupFile, null, 2);
  } finally {
    secretBytes.fill(0);
  }
}

export async function importEncryptedCmsVaultBackup(
  rawJson: string,
  passphrase: string,
): Promise<VaultBackupItem[]> {
  const subtle = assertSecureCryptoContext();
  assertWithinMaxImportBytes(rawJson, "Encrypted backup file");

  const normalizedPassphrase = normalizeMasterPassword(passphrase);
  if (normalizedPassphrase.length === 0) {
    throw new Error("Backup passphrase is required.");
  }

  let parsedFile: unknown;
  try {
    parsedFile = JSON.parse(rawJson);
  } catch {
    throw new Error("Invalid encrypted backup JSON.");
  }

  if (!isRecord(parsedFile)) {
    throw new Error("Invalid encrypted backup file structure.");
  }

  if (parsedFile["format"] !== CMS_VAULT_BACKUP_FORMAT) {
    throw new Error("Unsupported vault backup format.");
  }
  if (parsedFile["version"] !== CMS_VAULT_BACKUP_VERSION) {
    throw new Error("Unsupported vault backup version.");
  }
  if (parsedFile["kdf"] !== CMS_VAULT_BACKUP_KDF) {
    throw new Error("Unsupported vault backup KDF algorithm.");
  }

  const kdfIterations = parsedFile["kdfIterations"];
  if (typeof kdfIterations !== "number") {
    throw new Error("Missing or invalid kdfIterations in backup file.");
  }
  assertValidBackupIterations(kdfIterations);

  const saltBase64 = parsedFile["saltBase64"];
  const ivBase64 = parsedFile["ivBase64"];
  const ciphertextBase64 = parsedFile["ciphertextBase64"];
  if (
    typeof saltBase64 !== "string" ||
    typeof ivBase64 !== "string" ||
    typeof ciphertextBase64 !== "string"
  ) {
    throw new Error("Backup file is missing required cryptographic fields.");
  }

  const salt = base64ToBytes(saltBase64);
  if (salt.byteLength < MIN_BACKUP_SALT_BYTES) {
    throw new Error(`Backup salt must be at least ${MIN_BACKUP_SALT_BYTES} bytes.`);
  }

  const iv = base64ToBytes(ivBase64);
  if (iv.byteLength !== BACKUP_IV_BYTES) {
    throw new Error("Invalid backup IV length.");
  }

  const ciphertext = base64ToBytes(ciphertextBase64);
  if (ciphertext.byteLength < AES_GCM_TAG_BYTES) {
    throw new Error("Backup ciphertext is truncated.");
  }

  const secretBytes = textEncoder.encode(normalizedPassphrase);
  try {
    const key = await deriveKek(secretBytes, salt, kdfIterations);
    const additionalData = textEncoder.encode(CMS_VAULT_BACKUP_AAD);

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

    const decryptedJson = textDecoder.decode(new Uint8Array(plainBuffer));
    const decryptedPayload: unknown = JSON.parse(decryptedJson);
    if (!isRecord(decryptedPayload) || !Array.isArray(decryptedPayload["items"])) {
      throw new Error("Decrypted backup payload is missing items array.");
    }

    return decryptedPayload["items"].map((item, index) => parseValidatedBackupItem(item, index));
  } finally {
    secretBytes.fill(0);
  }
}

function escapeXml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

function unescapeXml(value: string): string {
  return value.replace(
    /&(#x[0-9a-fA-F]+|#[0-9]+|amp|lt|gt|quot|apos);/g,
    (match, entity: string) => {
      if (entity === "amp") {
        return "&";
      }
      if (entity === "lt") {
        return "<";
      }
      if (entity === "gt") {
        return ">";
      }
      if (entity === "quot") {
        return '"';
      }
      if (entity === "apos") {
        return "'";
      }
      if (entity.startsWith("#x")) {
        const codePoint = Number.parseInt(entity.slice(2), 16);
        return Number.isFinite(codePoint) && codePoint >= 0 && codePoint <= 0x10ffff
          ? String.fromCodePoint(codePoint)
          : match;
      }
      if (entity.startsWith("#")) {
        const codePoint = Number.parseInt(entity.slice(1), 10);
        return Number.isFinite(codePoint) && codePoint >= 0 && codePoint <= 0x10ffff
          ? String.fromCodePoint(codePoint)
          : match;
      }
      return match;
    },
  );
}

function renderKeePassStringField(
  key: string,
  value: string,
  indent: string,
  protectInMemory = false,
): string {
  const valueTag = protectInMemory
    ? `<Value ProtectInMemory="True">${escapeXml(value)}</Value>`
    : `<Value>${escapeXml(value)}</Value>`;
  return `${indent}<String>\n${indent}  <Key>${escapeXml(key)}</Key>\n${indent}  ${valueTag}\n${indent}</String>`;
}

export function exportKeePassXml2(items: VaultBackupItem[], databaseName = "CMS Vault"): string {
  const grouped = new Map<string, VaultBackupItem[]>();
  for (const item of items) {
    const category = item.category.trim() || "General";
    const bucket = grouped.get(category);
    if (bucket !== undefined) {
      bucket.push(item);
    } else {
      grouped.set(category, [item]);
    }
  }

  const lines: string[] = [
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>',
    "<KeePassFile>",
    "  <Meta>",
    "    <Generator>CMS Vault</Generator>",
    `    <DatabaseName>${escapeXml(databaseName)}</DatabaseName>`,
    "  </Meta>",
    "  <Root>",
    "    <Group>",
    `      <Name>${escapeXml(databaseName)}</Name>`,
  ];

  for (const [category, categoryItems] of grouped.entries()) {
    lines.push("      <Group>");
    lines.push(`        <Name>${escapeXml(category)}</Name>`);

    for (const item of categoryItems) {
      lines.push("        <Entry>");
      if (item.id.length > 0) {
        lines.push(`          <UUID>${escapeXml(item.id)}</UUID>`);
      }
      lines.push(renderKeePassStringField("Title", item.title, "          "));
      lines.push(renderKeePassStringField("UserName", item.username, "          "));
      lines.push(renderKeePassStringField("Password", item.password, "          ", true));
      lines.push(renderKeePassStringField("URL", item.url, "          "));
      lines.push(renderKeePassStringField("Notes", item.notes, "          "));

      if (item.totpSecret !== undefined && item.totpSecret.length > 0) {
        lines.push(renderKeePassStringField("otp", item.totpSecret, "          ", true));
      }

      if (item.tags.length > 0) {
        lines.push(`          <Tags>${escapeXml(item.tags.join(";"))}</Tags>`);
      }

      if (item.passwordChangedAt !== undefined && item.passwordChangedAt.length > 0) {
        lines.push("          <Times>");
        lines.push(
          `            <LastModificationTime>${escapeXml(item.passwordChangedAt)}</LastModificationTime>`,
        );
        lines.push("          </Times>");
      }

      if (item.passwordHistory !== undefined && item.passwordHistory.length > 0) {
        lines.push("          <History>");
        for (const historyEntry of item.passwordHistory) {
          lines.push("            <Entry>");
          lines.push(
            renderKeePassStringField("Password", historyEntry.password, "              ", true),
          );
          if (historyEntry.changedAt.length > 0) {
            lines.push("              <Times>");
            lines.push(
              `                <LastModificationTime>${escapeXml(historyEntry.changedAt)}</LastModificationTime>`,
            );
            lines.push("              </Times>");
          }
          lines.push("            </Entry>");
        }
        lines.push("          </History>");
      }

      lines.push("        </Entry>");
    }

    lines.push("      </Group>");
  }

  lines.push("    </Group>");
  lines.push("  </Root>");
  lines.push("</KeePassFile>");

  return lines.join("\n");
}

interface MutableKeePassEntry {
  id: string;
  title: string;
  username: string;
  password: string;
  url: string;
  notes: string;
  tags: string[];
  totpSecret?: string | undefined;
  passwordChangedAt?: string | undefined;
  passwordHistory: VaultPasswordHistoryEntry[];
  binaryCount: number;
}

interface MutableKeePassHistoryEntry {
  password: string;
  changedAt: string;
}

function findTagEnd(xml: string, start: number): number {
  let quote: '"' | "'" | null = null;
  for (let i = start; i < xml.length; i += 1) {
    const ch = xml[i];
    if (quote !== null) {
      if (ch === quote) {
        quote = null;
      }
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (ch === ">") {
      return i;
    }
  }
  return -1;
}

function createEmptyKeePassEntry(): MutableKeePassEntry {
  return {
    id: "",
    title: "",
    username: "",
    password: "",
    url: "",
    notes: "",
    tags: [],
    passwordHistory: [],
    binaryCount: 0,
  };
}

function parseKeePassTags(raw: string): string[] {
  return raw
    .split(/[;,]/)
    .map((tag) => tag.trim())
    .filter((tag) => tag.length > 0);
}

export function importKeePassXml2(xml: string): KeePassImportResult {
  assertWithinMaxImportBytes(xml, "KeePass XML file");

  if (/<!\s*(DOCTYPE|ENTITY)\b/i.test(xml)) {
    throw new Error("XML DOCTYPE and ENTITY declarations are forbidden.");
  }

  if (!/<KeePassFile(?:\s|>)/i.test(xml)) {
    throw new Error("Invalid KeePass XML 2.x document: missing <KeePassFile> root element.");
  }

  const items: VaultBackupItem[] = [];
  const warnings: string[] = [];

  const tagStack: string[] = [];
  const groupNameStack: string[] = [];
  let inHistory = false;
  let inString = false;
  let inTimes = false;
  let currentEntry: MutableKeePassEntry | null = null;
  let currentHistoryEntry: MutableKeePassHistoryEntry | null = null;
  let currentStringKey = "";
  let currentStringValue = "";
  let textBuffer = "";
  let metaBinaryCount = 0;
  let entryBinaryTotal = 0;

  let pos = 0;
  while (pos < xml.length) {
    const nextLt = xml.indexOf("<", pos);
    if (nextLt === -1) {
      break;
    }

    if (nextLt > pos) {
      textBuffer += unescapeXml(xml.slice(pos, nextLt));
    }

    if (xml.startsWith("<!--", nextLt)) {
      const commentEnd = xml.indexOf("-->", nextLt + 4);
      if (commentEnd === -1) {
        throw new Error("Malformed XML: unterminated comment.");
      }
      pos = commentEnd + 3;
      continue;
    }

    if (xml.startsWith("<![CDATA[", nextLt)) {
      const cdataEnd = xml.indexOf("]]>", nextLt + 9);
      if (cdataEnd === -1) {
        throw new Error("Malformed XML: unterminated CDATA section.");
      }
      textBuffer += xml.slice(nextLt + 9, cdataEnd);
      pos = cdataEnd + 3;
      continue;
    }

    if (xml.startsWith("<?", nextLt)) {
      const piEnd = xml.indexOf("?>", nextLt + 2);
      if (piEnd === -1) {
        throw new Error("Malformed XML: unterminated processing instruction.");
      }
      pos = piEnd + 2;
      continue;
    }

    const tagEnd = findTagEnd(xml, nextLt + 1);
    if (tagEnd === -1) {
      throw new Error("Malformed XML: unterminated tag.");
    }

    const rawTag = xml.slice(nextLt + 1, tagEnd).trim();
    pos = tagEnd + 1;

    if (rawTag.length === 0) {
      continue;
    }

    const isClosing = rawTag.startsWith("/");
    const isSelfClosing = !isClosing && rawTag.endsWith("/");
    const tagBody = isClosing
      ? rawTag.slice(1).trim()
      : isSelfClosing
        ? rawTag.slice(0, -1).trim()
        : rawTag;
    const tagNameMatch = /^([A-Za-z_][A-Za-z0-9_.:-]*)/.exec(tagBody);
    const tagName = tagNameMatch?.[1];
    if (tagName === undefined) {
      continue;
    }

    if (isSelfClosing) {
      if (tagName === "Binary") {
        if (currentEntry !== null && !inHistory) {
          currentEntry.binaryCount += 1;
          entryBinaryTotal += 1;
        } else if (tagStack.includes("Meta")) {
          metaBinaryCount += 1;
        }
      } else if (tagName === "Value" && inString) {
        currentStringValue = "";
      } else if (tagName === "Key" && inString) {
        currentStringKey = "";
      }
      textBuffer = "";
      continue;
    }

    if (!isClosing) {
      tagStack.push(tagName);
      textBuffer = "";

      if (tagName === "Group") {
        groupNameStack.push("");
      } else if (tagName === "History" && currentEntry !== null) {
        inHistory = true;
      } else if (tagName === "Entry") {
        if (inHistory && currentEntry !== null) {
          currentHistoryEntry = { password: "", changedAt: "" };
        } else if (currentEntry === null) {
          currentEntry = createEmptyKeePassEntry();
        }
      } else if (tagName === "String" && (currentEntry !== null || currentHistoryEntry !== null)) {
        inString = true;
        currentStringKey = "";
        currentStringValue = "";
      } else if (tagName === "Times" && (currentEntry !== null || currentHistoryEntry !== null)) {
        inTimes = true;
      } else if (tagName === "Binary") {
        if (currentEntry !== null && !inHistory) {
          currentEntry.binaryCount += 1;
          entryBinaryTotal += 1;
        } else if (tagStack.includes("Meta")) {
          metaBinaryCount += 1;
        }
      }
      continue;
    }

    // Closing tag
    const capturedText = textBuffer;
    textBuffer = "";

    const poppedTag = tagStack.pop();
    const enclosingTag = tagStack[tagStack.length - 1];

    if (poppedTag !== tagName) {
      throw new Error(`Malformed XML: mismatched closing tag </${tagName}>.`);
    }

    if (tagName === "Name" && enclosingTag === "Group" && groupNameStack.length > 0) {
      groupNameStack[groupNameStack.length - 1] = capturedText.trim();
    } else if (tagName === "Group" && groupNameStack.length > 0) {
      groupNameStack.pop();
    } else if (tagName === "Key" && inString && enclosingTag === "String") {
      currentStringKey = capturedText.trim();
    } else if (tagName === "Value" && inString && enclosingTag === "String") {
      currentStringValue = capturedText;
    } else if (tagName === "String" && inString) {
      inString = false;
      if (inHistory && currentHistoryEntry !== null) {
        if (currentStringKey === "Password") {
          currentHistoryEntry.password = currentStringValue;
        }
      } else if (currentEntry !== null) {
        switch (currentStringKey) {
          case "Title":
            currentEntry.title = currentStringValue;
            break;
          case "UserName":
            currentEntry.username = currentStringValue;
            break;
          case "Password":
            currentEntry.password = currentStringValue;
            break;
          case "URL":
            currentEntry.url = currentStringValue;
            break;
          case "Notes":
            currentEntry.notes = currentStringValue;
            break;
          case "otp":
          case "TOTP Seed":
            if (currentStringValue.trim().length > 0) {
              currentEntry.totpSecret = currentStringValue.trim();
            }
            break;
          default:
            break;
        }
      }
      currentStringKey = "";
      currentStringValue = "";
    } else if (
      tagName === "UUID" &&
      currentEntry !== null &&
      !inHistory &&
      enclosingTag === "Entry"
    ) {
      currentEntry.id = capturedText.trim();
    } else if (
      tagName === "Tags" &&
      currentEntry !== null &&
      !inHistory &&
      enclosingTag === "Entry"
    ) {
      currentEntry.tags = parseKeePassTags(capturedText);
    } else if (tagName === "LastModificationTime" && inTimes && enclosingTag === "Times") {
      const trimmedDate = capturedText.trim();
      if (inHistory && currentHistoryEntry !== null) {
        currentHistoryEntry.changedAt = trimmedDate;
      } else if (currentEntry !== null && trimmedDate.length > 0) {
        currentEntry.passwordChangedAt = trimmedDate;
      }
    } else if (tagName === "Times" && inTimes) {
      inTimes = false;
    } else if (tagName === "History" && inHistory) {
      inHistory = false;
    } else if (tagName === "Entry") {
      if (inHistory && currentHistoryEntry !== null && currentEntry !== null) {
        if (currentHistoryEntry.password.length > 0) {
          currentEntry.passwordHistory.push({
            password: currentHistoryEntry.password,
            changedAt: currentHistoryEntry.changedAt,
          });
        }
        currentHistoryEntry = null;
      } else if (!inHistory && currentEntry !== null) {
        const resolvedId =
          currentEntry.id.length > 0 ? currentEntry.id : globalThis.crypto.randomUUID();
        const innermostGroup =
          groupNameStack.length > 0 ? (groupNameStack[groupNameStack.length - 1] ?? "") : "";
        const category = innermostGroup.length > 0 ? innermostGroup : "General";

        if (currentEntry.binaryCount > 0) {
          const entryLabel = currentEntry.title.length > 0 ? currentEntry.title : resolvedId;
          warnings.push(
            `Skipped ${currentEntry.binaryCount} unsupported binary attachment(s) in entry "${entryLabel}".`,
          );
        }

        const finalizedItem: VaultBackupItem = {
          id: resolvedId,
          title: currentEntry.title,
          username: currentEntry.username,
          password: currentEntry.password,
          url: currentEntry.url,
          category,
          notes: currentEntry.notes,
          tags: currentEntry.tags,
          ...(currentEntry.totpSecret !== undefined ? { totpSecret: currentEntry.totpSecret } : {}),
          ...(currentEntry.passwordChangedAt !== undefined
            ? { passwordChangedAt: currentEntry.passwordChangedAt }
            : {}),
          ...(currentEntry.passwordHistory.length > 0
            ? { passwordHistory: currentEntry.passwordHistory }
            : {}),
        };
        items.push(finalizedItem);
        currentEntry = null;
      }
    }
  }

  if (tagStack.length !== 0) {
    throw new Error("Truncated or malformed KeePass XML");
  }

  if (metaBinaryCount > 0 && entryBinaryTotal === 0) {
    warnings.push(
      `Skipped ${metaBinaryCount} unsupported binary attachment(s) in KeePass database metadata.`,
    );
  }

  return { items, warnings };
}

function buildDuplicateMatchKey(item: VaultBackupItem): string {
  return `${item.title.trim().toLowerCase()}\u0000${item.username.trim().toLowerCase()}\u0000${item.url.trim().toLowerCase()}`;
}

export function previewImportDuplicates(
  incoming: VaultBackupItem[],
  existing: VaultBackupItem[],
): ImportDuplicatePreview {
  const existingByKey = new Map<string, VaultBackupItem[]>();
  for (const existingItem of existing) {
    const key = buildDuplicateMatchKey(existingItem);
    const bucket = existingByKey.get(key);
    if (bucket !== undefined) {
      bucket.push(existingItem);
    } else {
      existingByKey.set(key, [existingItem]);
    }
  }

  const newItems: VaultBackupItem[] = [];
  const duplicates: VaultBackupItem[] = [];
  const conflicts: ImportDuplicateConflict[] = [];

  for (const incomingItem of incoming) {
    const key = buildDuplicateMatchKey(incomingItem);
    const matches = existingByKey.get(key);
    if (matches === undefined || matches.length === 0) {
      newItems.push(incomingItem);
      continue;
    }

    const exactMatch = matches.find((candidate) => candidate.password === incomingItem.password);
    if (exactMatch !== undefined) {
      duplicates.push(incomingItem);
      continue;
    }

    const firstExisting = matches[0];
    if (firstExisting !== undefined) {
      conflicts.push({
        incoming: incomingItem,
        existing: firstExisting,
      });
    }
  }

  return {
    newItems,
    duplicates,
    conflicts,
  };
}
