import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  analyzeVaultHealth,
  checkPasswordBreachKAnonymity,
  sha1HexUppercase,
  type PasswordHealthItem,
} from "./vaultHealth";

describe("vaultHealth", () => {
  it("detects weak, reused, and stale passwords and computes health score", () => {
    const nowMs = Date.parse("2026-06-01T00:00:00.000Z");
    const items: PasswordHealthItem[] = [
      {
        id: "strong-fresh",
        title: "Primary Email",
        password: "Correct-Horse-Battery-99!",
        passwordChangedAt: "2026-05-01T00:00:00.000Z",
      },
      {
        id: "weak-short",
        title: "Legacy Forum",
        password: "short",
        createdAt: "2026-04-01T00:00:00.000Z",
      },
      {
        id: "weak-single-class",
        title: "All Lowercase",
        password: "abcdefghijklmnop",
        createdAt: "2026-04-01T00:00:00.000Z",
      },
      {
        id: "reused-1",
        title: "Service A",
        password: "SharedStrongPassword#2026",
        passwordChangedAt: "2024-01-01T00:00:00.000Z",
      },
      {
        id: "reused-2",
        title: "Service B",
        password: "SharedStrongPassword#2026",
        createdAt: "2026-03-01T00:00:00.000Z",
      },
    ];

    const report = analyzeVaultHealth(items, nowMs, 365);

    assert.equal(report.total, 5);
    assert.deepEqual(report.weakIds, ["weak-short", "weak-single-class"]);
    assert.deepEqual(report.reusedGroups, [{ count: 2, itemIds: ["reused-1", "reused-2"] }]);
    assert.deepEqual(report.staleIds, ["reused-1"]);
    assert.equal(report.score, 63);
  });

  it("returns a perfect score for an empty vault", () => {
    const report = analyzeVaultHealth([]);
    assert.equal(report.total, 0);
    assert.equal(report.score, 100);
    assert.deepEqual(report.weakIds, []);
    assert.deepEqual(report.reusedGroups, []);
    assert.deepEqual(report.staleIds, []);
  });

  it("computes uppercase SHA-1 hex digests", async () => {
    const digest = await sha1HexUppercase("password");
    assert.equal(digest, "5BAA61E4C9B93F3F0682250B6CF8331B7EE68FD8");
  });

  it("checks breaches via k-Anonymity using only the 5-char SHA-1 prefix", async () => {
    const requestedUrls: string[] = [];
    const requestedHeaders: Array<HeadersInit | undefined> = [];

    const candidate = "MySecretPassphrase2026!";
    const fullHash = await sha1HexUppercase(candidate);
    const expectedPrefix = fullHash.slice(0, 5);
    const expectedSuffix = fullHash.slice(5);

    const mockMatchFetch: typeof fetch = async (input, init) => {
      const url = typeof input === "string" ? input : input.toString();
      requestedUrls.push(url);
      requestedHeaders.push(init?.headers);
      return new Response(`00000000000000000000000000000000000:0\r\n${expectedSuffix}:42\r\n`, {
        status: 200,
      });
    };

    const matchResult = await checkPasswordBreachKAnonymity(candidate, mockMatchFetch);
    assert.deepEqual(matchResult, { breached: true, count: 42 });
    assert.equal(requestedUrls.length, 1);
    assert.equal(requestedUrls[0], `https://api.pwnedpasswords.com/range/${expectedPrefix}`);
    assert.ok(!requestedUrls[0]?.includes(expectedSuffix));
    assert.ok(!requestedUrls[0]?.includes(candidate));
    assert.deepEqual(requestedHeaders[0], { "Add-Padding": "true" });

    const mockCleanFetch: typeof fetch = async () =>
      new Response("AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA:12\r\n", { status: 200 });

    const cleanResult = await checkPasswordBreachKAnonymity(candidate, mockCleanFetch);
    assert.deepEqual(cleanResult, { breached: false, count: 0 });
  });
});
