export type TotpAlgorithm = "SHA-1" | "SHA-256" | "SHA-512";

export interface ParsedTotpConfig {
  secret: string;
  algorithm: TotpAlgorithm;
  digits: number;
  period: number;
  issuer?: string;
  label?: string;
}

export interface TotpCodeResult {
  code: string;
  remainingSeconds: number;
  period: number;
}

export interface ClockSkewResult {
  skewed: boolean;
  diffSeconds: number;
}

const BASE32_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
const DEFAULT_DIGITS = 6;
const DEFAULT_PERIOD = 30;
const MIN_DIGITS = 6;
const MAX_DIGITS = 8;
const MIN_PERIOD = 1;
const MAX_PERIOD = 300;

/**
 * Decodes an RFC 4648 Base32 string into raw bytes.
 * Strips whitespace, hyphens, and trailing `=` padding before validation.
 */
export function decodeBase32(input: string): Uint8Array<ArrayBuffer> {
  const cleaned = input
    .replace(/[\s-]+/g, "")
    .toUpperCase()
    .replace(/=+$/, "");
  if (cleaned.length === 0) {
    throw new Error("Base32 secret must not be empty");
  }

  const output = new Uint8Array(Math.floor((cleaned.length * 5) / 8));
  let buffer = 0;
  let bitsLeft = 0;
  let outputIndex = 0;

  for (let i = 0; i < cleaned.length; i += 1) {
    const ch = cleaned.charAt(i);
    const value = BASE32_ALPHABET.indexOf(ch);
    if (value === -1) {
      throw new Error(`Invalid Base32 character: "${ch}"`);
    }

    buffer = (buffer << 5) | value;
    bitsLeft += 5;

    if (bitsLeft >= 8) {
      bitsLeft -= 8;
      output[outputIndex] = (buffer >>> bitsLeft) & 0xff;
      outputIndex += 1;
    }
  }

  if (outputIndex === 0) {
    throw new Error("Base32 secret is too short to decode");
  }

  return output.subarray(0, outputIndex) as Uint8Array<ArrayBuffer>;
}

function normalizeAlgorithm(raw: string | null): TotpAlgorithm {
  if (!raw) {
    return "SHA-1";
  }

  const normalized = raw.trim().toUpperCase();
  if (normalized === "SHA1" || normalized === "SHA-1") {
    return "SHA-1";
  }
  if (normalized === "SHA256" || normalized === "SHA-256") {
    return "SHA-256";
  }
  if (normalized === "SHA512" || normalized === "SHA-512") {
    return "SHA-512";
  }

  throw new Error(`Unsupported TOTP algorithm: "${raw}"`);
}

function parseIntegerParam(
  raw: string | null,
  fallback: number,
  min: number,
  max: number,
  name: string,
): number {
  if (raw === null || raw.trim() === "") {
    return fallback;
  }

  const parsed = Number(raw);
  if (!Number.isInteger(parsed) || parsed < min || parsed > max) {
    throw new Error(`Invalid TOTP ${name}: "${raw}"`);
  }

  return parsed;
}

/**
 * Parses either a raw Base32 secret or an `otpauth://totp/...` URI.
 */
export function parseTotpInput(input: string): ParsedTotpConfig {
  const trimmed = input.trim();
  if (trimmed.length === 0) {
    throw new Error("TOTP input must not be empty");
  }

  if (trimmed.toLowerCase().startsWith("otpauth://")) {
    let url: URL;
    try {
      url = new URL(trimmed);
    } catch {
      throw new Error("Invalid otpauth URI");
    }

    if (url.protocol !== "otpauth:" || url.hostname.toLowerCase() !== "totp") {
      throw new Error("Only otpauth://totp URIs are supported");
    }

    const secret = url.searchParams.get("secret")?.trim() ?? "";
    decodeBase32(secret);

    const algorithm = normalizeAlgorithm(url.searchParams.get("algorithm"));
    const digits = parseIntegerParam(
      url.searchParams.get("digits"),
      DEFAULT_DIGITS,
      MIN_DIGITS,
      MAX_DIGITS,
      "digits",
    );
    const period = parseIntegerParam(
      url.searchParams.get("period"),
      DEFAULT_PERIOD,
      MIN_PERIOD,
      MAX_PERIOD,
      "period",
    );

    const rawPath = url.pathname.replace(/^\/+/, "");
    const decodedLabel = rawPath.length > 0 ? decodeURIComponent(rawPath).trim() : "";
    const queryIssuer = url.searchParams.get("issuer")?.trim() ?? "";
    const colonIndex = decodedLabel.indexOf(":");
    const labelIssuer = colonIndex > 0 ? decodedLabel.slice(0, colonIndex).trim() : "";
    const resolvedIssuer = queryIssuer.length > 0 ? queryIssuer : labelIssuer;

    const config: ParsedTotpConfig = {
      secret,
      algorithm,
      digits,
      period,
    };

    if (resolvedIssuer.length > 0) {
      config.issuer = resolvedIssuer;
    }
    if (decodedLabel.length > 0) {
      config.label = decodedLabel;
    }

    return config;
  }

  decodeBase32(trimmed);
  return {
    secret: trimmed,
    algorithm: "SHA-1",
    digits: DEFAULT_DIGITS,
    period: DEFAULT_PERIOD,
  };
}

/**
 * Generates an RFC 6238 TOTP code using WebCrypto HMAC.
 */
export async function generateTotpCode(input: string, nowMs = Date.now()): Promise<TotpCodeResult> {
  const parsed = parseTotpInput(input);
  const keyBytes = decodeBase32(parsed.secret);

  const epochSeconds = Math.floor(nowMs / 1000);
  const counter = BigInt(Math.floor(epochSeconds / parsed.period));
  const counterBuffer = new ArrayBuffer(8);
  new DataView(counterBuffer).setBigUint64(0, counter, false);

  const hmacKey = await globalThis.crypto.subtle.importKey(
    "raw",
    keyBytes,
    { name: "HMAC", hash: { name: parsed.algorithm } },
    false,
    ["sign"],
  );

  const signatureBuffer = await globalThis.crypto.subtle.sign("HMAC", hmacKey, counterBuffer);
  const signature = new Uint8Array(signatureBuffer);
  const lastByte = signature[signature.length - 1];
  if (lastByte === undefined) {
    throw new Error("HMAC signature is empty");
  }

  const offset = lastByte & 0x0f;
  const b0 = signature[offset];
  const b1 = signature[offset + 1];
  const b2 = signature[offset + 2];
  const b3 = signature[offset + 3];
  if (b0 === undefined || b1 === undefined || b2 === undefined || b3 === undefined) {
    throw new Error("HMAC signature length is insufficient for dynamic truncation");
  }

  const binaryCode = ((b0 & 0x7f) << 24) | (b1 << 16) | (b2 << 8) | b3;
  const modulo = 10 ** parsed.digits;
  const code = String(binaryCode % modulo).padStart(parsed.digits, "0");

  const elapsed = ((epochSeconds % parsed.period) + parsed.period) % parsed.period;
  const remainingSeconds = parsed.period - elapsed;

  return {
    code,
    remainingSeconds,
    period: parsed.period,
  };
}

/**
 * Detects clock drift between the local client clock and a server ISO timestamp.
 */
export function detectClockSkew(
  serverTimeIso: string,
  localNowMs = Date.now(),
  thresholdSeconds = 30,
): ClockSkewResult {
  const serverMs = Date.parse(serverTimeIso);
  if (Number.isNaN(serverMs)) {
    throw new Error(`Invalid server timestamp: "${serverTimeIso}"`);
  }

  const rawDiffSeconds = (localNowMs - serverMs) / 1000;
  return {
    skewed: Math.abs(rawDiffSeconds) > thresholdSeconds,
    diffSeconds: Math.round(rawDiffSeconds),
  };
}
