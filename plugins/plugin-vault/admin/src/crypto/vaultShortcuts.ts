export interface VaultShortcuts {
  lock: string;
  copyUsername: string;
  copyPassword: string;
  copyTotp: string;
  focusSearch: string;
}

export const DEFAULT_VAULT_SHORTCUTS = {
  lock: "Ctrl+Shift+L",
  copyUsername: "Ctrl+B",
  copyPassword: "Ctrl+C",
  copyTotp: "Ctrl+Shift+T",
  focusSearch: "/",
} as const satisfies VaultShortcuts;

export interface KeyboardEventLike {
  key: string;
  ctrlKey: boolean;
  metaKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
}

interface ParsedShortcut {
  ctrl: boolean;
  alt: boolean;
  shift: boolean;
  key: string;
}

interface EditableElementLike {
  tagName?: unknown;
  isContentEditable?: unknown;
  getAttribute?: unknown;
}

const STANDALONE_MODIFIER_KEYS = new Set(["Control", "Shift", "Alt", "Meta", "AltGraph", "OS"]);

const EDITABLE_TAG_NAMES = new Set(["INPUT", "TEXTAREA", "SELECT"]);

function isSingleAsciiLetter(value: string): boolean {
  return value.length === 1 && /^[a-zA-Z]$/.test(value);
}

function isSingleNonLetterSymbol(value: string): boolean {
  return value.length === 1 && !/^[a-zA-Z]$/.test(value);
}

function normalizeKeyName(rawKey: string): string | null {
  if (rawKey === " ") {
    return "Space";
  }

  const trimmed = rawKey.trim();
  if (!trimmed || STANDALONE_MODIFIER_KEYS.has(trimmed)) {
    return null;
  }

  if (trimmed.toLowerCase() === "space") {
    return "Space";
  }

  if (isSingleAsciiLetter(trimmed)) {
    return trimmed.toUpperCase();
  }

  return trimmed;
}

function parseShortcutBinding(binding: string): ParsedShortcut | null {
  const trimmed = binding.trim();
  if (!trimmed) {
    return null;
  }

  if (trimmed === "+") {
    return { ctrl: false, alt: false, shift: false, key: "+" };
  }

  let ctrl = false;
  let alt = false;
  let shift = false;
  let rawParts: string[];

  if (trimmed.endsWith("++")) {
    const prefix = trimmed.slice(0, -2);
    rawParts = [...prefix.split("+"), "+"];
  } else {
    rawParts = trimmed.split("+");
  }

  let keyPart: string | null = null;

  for (const part of rawParts) {
    const token = part.trim();
    if (!token) {
      return null;
    }

    const lower = token.toLowerCase();
    if (lower === "ctrl" || lower === "control" || lower === "cmd" || lower === "meta") {
      ctrl = true;
    } else if (lower === "alt" || lower === "option") {
      alt = true;
    } else if (lower === "shift") {
      shift = true;
    } else if (keyPart !== null) {
      return null;
    } else {
      keyPart = token;
    }
  }

  if (keyPart === null) {
    return null;
  }

  const normalizedKey = normalizeKeyName(keyPart);
  if (normalizedKey === null) {
    return null;
  }

  return { ctrl, alt, shift, key: normalizedKey };
}

export function formatShortcutFromEvent(event: KeyboardEventLike): string | null {
  const normalizedKey = normalizeKeyName(event.key);
  if (normalizedKey === null) {
    return null;
  }

  const parts: string[] = [];

  if (event.ctrlKey || event.metaKey) {
    parts.push("Ctrl");
  }

  if (event.altKey) {
    parts.push("Alt");
  }

  if (event.shiftKey && !isSingleNonLetterSymbol(normalizedKey)) {
    parts.push("Shift");
  }

  parts.push(normalizedKey);
  return parts.join("+");
}

export function matchesShortcut(event: KeyboardEventLike, binding: string): boolean {
  const parsed = parseShortcutBinding(binding);
  if (parsed === null) {
    return false;
  }

  const eventKey = normalizeKeyName(event.key);
  if (eventKey === null) {
    return false;
  }

  const eventCtrl = event.ctrlKey || event.metaKey;
  if (eventCtrl !== parsed.ctrl || event.altKey !== parsed.alt) {
    return false;
  }

  const ignoreShiftForSymbol = isSingleNonLetterSymbol(parsed.key) && !parsed.shift;
  if (!ignoreShiftForSymbol && event.shiftKey !== parsed.shift) {
    return false;
  }

  return eventKey.toLowerCase() === parsed.key.toLowerCase();
}

export function isEditableTarget(target: EventTarget | null): boolean {
  if (!target || typeof target !== "object") {
    return false;
  }

  const candidate = target as EditableElementLike;

  if (
    typeof candidate.tagName === "string" &&
    EDITABLE_TAG_NAMES.has(candidate.tagName.toUpperCase())
  ) {
    return true;
  }

  if (candidate.isContentEditable === true) {
    return true;
  }

  if (typeof candidate.getAttribute === "function") {
    const contentEditable = (candidate.getAttribute as (name: string) => string | null)(
      "contenteditable",
    );
    if (
      contentEditable === "" ||
      contentEditable === "true" ||
      contentEditable === "plaintext-only"
    ) {
      return true;
    }
  }

  return false;
}
