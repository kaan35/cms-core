import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { decodeBase32, detectClockSkew, generateTotpCode, parseTotpInput } from "./vaultTotp";

const RFC_SHA1_SECRET_BASE32 = "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ";

describe("vaultTotp", () => {
  it("generates RFC 6238 SHA-1 test vectors accurately", async () => {
    const at59s = await generateTotpCode(RFC_SHA1_SECRET_BASE32, 59_000);
    assert.equal(at59s.code, "287082");
    assert.equal(at59s.period, 30);
    assert.equal(at59s.remainingSeconds, 1);

    const at59sEightDigits = await generateTotpCode(
      `otpauth://totp/RFC:Test?secret=${RFC_SHA1_SECRET_BASE32}&digits=8&period=30&algorithm=SHA1`,
      59_000,
    );
    assert.equal(at59sEightDigits.code, "94287082");

    const at1111111109s = await generateTotpCode(RFC_SHA1_SECRET_BASE32, 1_111_111_109_000);
    assert.equal(at1111111109s.code, "081804");
  });

  it("parses otpauth://totp URIs with issuer, digits, period, and algorithm", () => {
    const parsed = parseTotpInput(
      `otpauth://totp/GitHub:dev%40example.com?secret=${RFC_SHA1_SECRET_BASE32}&issuer=GitHub&algorithm=SHA256&digits=8&period=60`,
    );

    assert.equal(parsed.secret, RFC_SHA1_SECRET_BASE32);
    assert.equal(parsed.issuer, "GitHub");
    assert.equal(parsed.label, "GitHub:dev@example.com");
    assert.equal(parsed.algorithm, "SHA-256");
    assert.equal(parsed.digits, 8);
    assert.equal(parsed.period, 60);
  });

  it("decodes Base32 strings with spaces, hyphens, lowercase, and padding", () => {
    const decoded = decodeBase32("gezd-gnbv gy3t qojq====");
    assert.equal(new TextDecoder().decode(decoded), "1234567890");
  });

  it("fails closed on invalid Base32 inputs and unsupported otpauth URIs", () => {
    assert.throws(() => decodeBase32(""), /must not be empty/i);
    assert.throws(() => decodeBase32("INVALID0189!"), /invalid base32 character/i);
    assert.throws(() => parseTotpInput("   "), /must not be empty/i);
    assert.throws(
      () => parseTotpInput(`otpauth://hotp/Test?secret=${RFC_SHA1_SECRET_BASE32}`),
      /only otpauth:\/\/totp/i,
    );
    assert.throws(
      () => parseTotpInput(`otpauth://totp/Test?secret=${RFC_SHA1_SECRET_BASE32}&algorithm=MD5`),
      /unsupported totp algorithm/i,
    );
  });

  it("detects clock skew beyond threshold and allows drift within threshold", () => {
    const serverTime = "2026-06-01T12:00:00.000Z";
    const serverMs = Date.parse(serverTime);

    const exact = detectClockSkew(serverTime, serverMs);
    assert.equal(exact.skewed, false);
    assert.equal(exact.diffSeconds, 0);

    const withinThreshold = detectClockSkew(serverTime, serverMs + 30_000, 30);
    assert.equal(withinThreshold.skewed, false);
    assert.equal(withinThreshold.diffSeconds, 30);

    const aheadDrift = detectClockSkew(serverTime, serverMs + 45_000, 30);
    assert.equal(aheadDrift.skewed, true);
    assert.equal(aheadDrift.diffSeconds, 45);

    const behindDrift = detectClockSkew(serverTime, serverMs - 31_000, 30);
    assert.equal(behindDrift.skewed, true);
    assert.equal(behindDrift.diffSeconds, -31);

    assert.throws(() => detectClockSkew("not-a-date"), /invalid server timestamp/i);
  });
});
