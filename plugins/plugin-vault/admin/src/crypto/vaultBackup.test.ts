import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  exportEncryptedCmsVaultBackup,
  exportKeePassXml2,
  importEncryptedCmsVaultBackup,
  importKeePassXml2,
  previewImportDuplicates,
  type CmsVaultBackupFile,
  type VaultBackupItem,
} from "./vaultBackup.js";
import { base64ToBytes, bytesToBase64, MIN_PBKDF2_ITERATIONS } from "./vaultCrypto.js";

const SAMPLE_ITEMS: VaultBackupItem[] = [
  {
    id: "item-1",
    title: 'E-Devlet Kap\u0131s\u0131 <Resmi> & "Portal"',
    username: "tc_kullanici_1",
    password: "G\u00fc\u00e7l\u00fc\u015eifre!2026<&>'\"",
    url: "https://turkiye.gov.tr/?a=1&b=2",
    category: "Devlet & Resmi",
    notes:
      "Sat\u0131r 1: \u00d6nemli not <dikkat>\nSat\u0131r 2: 'tek t\u0131rnak' & \"\u00e7ift t\u0131rnak\"",
    tags: ["resmi", "t\u00fcrkiye", "kimlik"],
    totpSecret: "otpauth://totp/EDevlet:tc_kullanici_1?secret=JBSWY3DPEHPK3PXP&issuer=EDevlet",
    passwordChangedAt: "2026-05-01T10:30:00.000Z",
    passwordHistory: [
      {
        password: "Eski\u015eifre!2025",
        changedAt: "2025-05-01T10:30:00.000Z",
      },
    ],
  },
  {
    id: "item-2",
    title: "Production PostgreSQL",
    username: "postgres",
    password: "DbSecret#987654321",
    url: "postgres://db.internal:5432/cms",
    category: "Infrastructure",
    notes: "Primary cluster credentials",
    tags: ["db", "prod"],
  },
];

describe("vaultBackup", () => {
  it("round-trips encrypted .cmsvault backup and rejects wrong passphrase, tampered ciphertext, and weak iterations", async () => {
    const passphrase = "StrongBackupPassphrase2026!";
    const exportedJson = await exportEncryptedCmsVaultBackup(SAMPLE_ITEMS, passphrase);

    const parsedMeta = JSON.parse(exportedJson) as CmsVaultBackupFile;
    assert.equal(parsedMeta.format, "cms-vault-backup");
    assert.equal(parsedMeta.version, 1);
    assert.equal(parsedMeta.kdf, "pbkdf2-sha512");
    assert.equal(parsedMeta.kdfIterations, MIN_PBKDF2_ITERATIONS);

    const imported = await importEncryptedCmsVaultBackup(exportedJson, passphrase);
    assert.deepEqual(imported, SAMPLE_ITEMS);

    // Wrong passphrase fails closed
    await assert.rejects(async () =>
      importEncryptedCmsVaultBackup(exportedJson, "WrongBackupPassphrase2026!"),
    );

    // Tampered ciphertext fails closed
    const cipherBytes = base64ToBytes(parsedMeta.ciphertextBase64);
    const firstByte = cipherBytes[0];
    assert.notEqual(firstByte, undefined);
    cipherBytes[0] = (firstByte ?? 0) ^ 0xff;
    const tamperedFile: CmsVaultBackupFile = {
      ...parsedMeta,
      ciphertextBase64: bytesToBase64(cipherBytes),
    };
    await assert.rejects(async () =>
      importEncryptedCmsVaultBackup(JSON.stringify(tamperedFile), passphrase),
    );

    // Weak KDF iterations (< 600_000) fail closed on both export and import
    await assert.rejects(
      async () => exportEncryptedCmsVaultBackup(SAMPLE_ITEMS, passphrase, 100_000),
      /600000/,
    );
    const weakIterationFile = {
      ...parsedMeta,
      kdfIterations: 599_999,
    };
    await assert.rejects(
      async () => importEncryptedCmsVaultBackup(JSON.stringify(weakIterationFile), passphrase),
      /600000/,
    );

    // Short passphrase (< 12 chars) fails closed on export
    await assert.rejects(
      async () => exportEncryptedCmsVaultBackup(SAMPLE_ITEMS, "short-pass"),
      /at least 12 characters/,
    );
  });

  it("round-trips KeePass XML 2.x with Turkish characters, XML special characters, groups, TOTP, tags, notes, and history", () => {
    const xml = exportKeePassXml2(SAMPLE_ITEMS, "Kaan Kasa & <Test>");
    assert.ok(xml.includes("<KeePassFile>"));
    assert.ok(xml.includes("<DatabaseName>Kaan Kasa &amp; &lt;Test&gt;</DatabaseName>"));

    const result = importKeePassXml2(xml);
    assert.equal(result.warnings.length, 0);
    assert.deepEqual(result.items, SAMPLE_ITEMS);
  });

  it("records warnings for unsupported KeePass binary attachments without silently dropping information", () => {
    const xmlWithBinary = `<?xml version="1.0" encoding="UTF-8"?>
<KeePassFile>
  <Root>
    <Group>
      <Name>Root</Name>
      <Group>
        <Name>SSH Keys</Name>
        <Entry>
          <UUID>ssh-entry-1</UUID>
          <String><Key>Title</Key><Value>Bastion Host</Value></String>
          <String><Key>UserName</Key><Value>ubuntu</Value></String>
          <String><Key>Password</Key><Value>key-passphrase</Value></String>
          <String><Key>TOTP Seed</Key><Value>JBSWY3DPEHPK3PXP</Value></String>
          <Binary><Key>id_ed25519</Key><Value Ref="0" /></Binary>
        </Entry>
      </Group>
    </Group>
  </Root>
</KeePassFile>`;

    const result = importKeePassXml2(xmlWithBinary);
    assert.equal(result.items.length, 1);
    assert.equal(result.items[0]?.title, "Bastion Host");
    assert.equal(result.items[0]?.category, "SSH Keys");
    assert.equal(result.items[0]?.totpSecret, "JBSWY3DPEHPK3PXP");
    assert.equal(result.warnings.length, 1);
    assert.ok(result.warnings[0]?.includes("Bastion Host"));
  });

  it("rejects KeePass XML payloads containing XXE DOCTYPE or ENTITY declarations fail-closed", () => {
    const xxePayload = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE foo [<!ENTITY xxe SYSTEM "file:///etc/passwd">]>
<KeePassFile>
  <Root>
    <Group>
      <Name>Root</Name>
      <Entry>
        <String><Key>Title</Key><Value>&xxe;</Value></String>
      </Entry>
    </Group>
  </Root>
</KeePassFile>`;

    assert.throws(
      () => importKeePassXml2(xxePayload),
      /DOCTYPE and ENTITY declarations are forbidden/,
    );
  });

  it("categorizes new, duplicate, and conflicting items in previewImportDuplicates", () => {
    const existing: VaultBackupItem[] = [
      {
        id: "existing-1",
        title: "GitHub",
        username: "dev@example.com",
        password: "same-password-123",
        url: "https://github.com",
        category: "Dev",
        notes: "",
        tags: [],
      },
      {
        id: "existing-2",
        title: "AWS Console",
        username: "cloud@example.com",
        password: "old-aws-password",
        url: "https://console.aws.amazon.com",
        category: "Cloud",
        notes: "",
        tags: [],
      },
    ];

    const incoming: VaultBackupItem[] = [
      {
        id: "in-1",
        title: "github",
        username: "DEV@EXAMPLE.COM",
        password: "same-password-123",
        url: "HTTPS://GITHUB.COM",
        category: "Dev",
        notes: "",
        tags: [],
      },
      {
        id: "in-2",
        title: "AWS Console",
        username: "cloud@example.com",
        password: "rotated-aws-password",
        url: "https://console.aws.amazon.com",
        category: "Cloud",
        notes: "",
        tags: [],
      },
      {
        id: "in-3",
        title: "Stripe",
        username: "billing@example.com",
        password: "stripe-secret-password",
        url: "https://dashboard.stripe.com",
        category: "Finance",
        notes: "",
        tags: [],
      },
    ];

    const preview = previewImportDuplicates(incoming, existing);
    assert.equal(preview.newItems.length, 1);
    assert.equal(preview.newItems[0]?.id, "in-3");

    assert.equal(preview.duplicates.length, 1);
    assert.equal(preview.duplicates[0]?.id, "in-1");

    assert.equal(preview.conflicts.length, 1);
    assert.equal(preview.conflicts[0]?.incoming.id, "in-2");
    assert.equal(preview.conflicts[0]?.existing.id, "existing-2");
  });
});
