import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import {
  formatTimestamp,
  parseRestoreArgs,
  runDbRestore,
  validateArchiveFile,
  type DockerExecIO,
  type DockerExecResult,
} from "../../scripts/db-restore.js";

function createCaptureStream() {
  const chunks: string[] = [];
  return {
    stream: {
      write(chunk: string) {
        chunks.push(chunk);
        return true;
      },
    },
    output() {
      return chunks.join("");
    },
  };
}

function withTempWorkspace(fn: (tmpDir: string) => Promise<void> | void) {
  return async () => {
    const tmpDir = mkdtempSync(path.join(os.tmpdir(), "cms-db-restore-test-"));
    try {
      await fn(tmpDir);
    } finally {
      rmSync(tmpDir, { recursive: true, force: true });
    }
  };
}

describe("parseRestoreArgs", () => {
  it("returns safe defaults when called with no arguments", () => {
    const options = parseRestoreArgs([]);
    assert.deepEqual(options, {
      file: "backups/backup-latest.archive",
      yes: false,
      drop: false,
      skipPreBackup: false,
      dryRun: false,
      service: "mongo",
      help: false,
    });
  });

  it("parses custom flags and short aliases", () => {
    const options = parseRestoreArgs([
      "-f",
      "backups/custom.archive",
      "--yes",
      "--drop",
      "--dry-run",
      "--skip-pre-backup",
      "--service",
      "mongo_primary-1",
    ]);
    assert.deepEqual(options, {
      file: "backups/custom.archive",
      yes: true,
      drop: true,
      skipPreBackup: true,
      dryRun: true,
      service: "mongo_primary-1",
      help: false,
    });
  });

  it("supports --force, --help, and equals-separated value flags", () => {
    const options = parseRestoreArgs([
      "--file=backups/snap.archive",
      "--service=db-main",
      "--force",
      "-h",
    ]);
    assert.equal(options.file, "backups/snap.archive");
    assert.equal(options.service, "db-main");
    assert.equal(options.yes, true);
    assert.equal(options.help, true);
  });

  it("rejects invalid service names containing shell metacharacters", () => {
    assert.throws(() => parseRestoreArgs(["--service", "mongo;rm -rf /"]), /Invalid service name/);
    assert.throws(() => parseRestoreArgs(["--service=../mongo"]), /Invalid service name/);
    assert.throws(() => parseRestoreArgs(["--service="]), /Invalid service name/);
  });

  it("rejects unknown flags and missing flag values", () => {
    assert.throws(() => parseRestoreArgs(["--unknown-flag"]), /Unknown argument/);
    assert.throws(() => parseRestoreArgs(["--file"]), /Missing value for --file/);
    assert.throws(() => parseRestoreArgs(["--service"]), /Missing value for --service/);
  });
});

describe("validateArchiveFile", () => {
  it(
    "returns resolvedPath and sizeBytes for a non-empty regular file",
    withTempWorkspace((tmpDir) => {
      const archiveRel = "backups/test.archive";
      const archiveAbs = path.join(tmpDir, archiveRel);
      mkdirSync(path.dirname(archiveAbs), { recursive: true });
      writeFileSync(archiveAbs, "mock-bson-archive-content");

      const result = validateArchiveFile(archiveRel, tmpDir);
      assert.equal(result.resolvedPath, archiveAbs);
      assert.equal(result.sizeBytes, Buffer.byteLength("mock-bson-archive-content"));
    }),
  );

  it(
    "fails closed when the archive file does not exist",
    withTempWorkspace((tmpDir) => {
      assert.throws(
        () => validateArchiveFile("backups/missing.archive", tmpDir),
        /Archive file not found/,
      );
    }),
  );

  it(
    "fails closed when the archive file is 0 bytes",
    withTempWorkspace((tmpDir) => {
      const emptyPath = path.join(tmpDir, "empty.archive");
      writeFileSync(emptyPath, "");

      assert.throws(() => validateArchiveFile("empty.archive", tmpDir), /empty \(0 bytes\)/);
    }),
  );

  it(
    "fails closed when the archive path is a directory",
    withTempWorkspace((tmpDir) => {
      const dirPath = path.join(tmpDir, "backups");
      mkdirSync(dirPath, { recursive: true });

      assert.throws(() => validateArchiveFile("backups", tmpDir), /not a regular file/);
    }),
  );
});

describe("formatTimestamp", () => {
  it("formats UTC dates as YYYYMMDD-HHMMSS", () => {
    const fixedDate = new Date("2026-11-28T09:05:03.000Z");
    assert.equal(formatTimestamp(fixedDate), "20261128-090503");
  });
});

describe("runDbRestore", () => {
  it(
    "returns dry-run without invoking Docker or interactive prompt",
    withTempWorkspace(async (tmpDir) => {
      const archivePath = path.join(tmpDir, "backups", "backup-latest.archive");
      mkdirSync(path.dirname(archivePath), { recursive: true });
      writeFileSync(archivePath, "valid-archive-bytes");

      let dockerInvoked = false;
      let promptInvoked = false;
      const stdout = createCaptureStream();
      const stderr = createCaptureStream();

      const options = parseRestoreArgs(["--dry-run", "--drop"]);
      const result = await runDbRestore(options, {
        cwd: tmpDir,
        now: () => new Date("2026-11-28T13:00:00.000Z"),
        stdout: stdout.stream,
        stderr: stderr.stream,
        execDocker: () => {
          dockerInvoked = true;
          return { status: 0 };
        },
        promptConfirm: () => {
          promptInvoked = true;
          return "RESTORE";
        },
      });

      assert.equal(dockerInvoked, false);
      assert.equal(promptInvoked, false);
      assert.equal(result.status, "dry-run");
      assert.equal(result.archivePath, archivePath);
      assert.equal(
        result.preBackupPath,
        path.join(tmpDir, "backups", "pre-restore-20261128-130000.archive"),
      );
      assert.match(stdout.output(), /\[dry-run\]/);
      assert.match(stdout.output(), /mongorestore --archive --drop/);
    }),
  );

  it(
    "aborts cleanly without invoking Docker when confirmation input is not exact RESTORE",
    withTempWorkspace(async (tmpDir) => {
      const archivePath = path.join(tmpDir, "backups", "backup-latest.archive");
      mkdirSync(path.dirname(archivePath), { recursive: true });
      writeFileSync(archivePath, "valid-archive-bytes");

      let dockerInvoked = false;
      const stdout = createCaptureStream();
      const stderr = createCaptureStream();

      const options = parseRestoreArgs([]);
      const result = await runDbRestore(options, {
        cwd: tmpDir,
        stdout: stdout.stream,
        stderr: stderr.stream,
        execDocker: () => {
          dockerInvoked = true;
          return { status: 0 };
        },
        promptConfirm: async () => "restore",
      });

      assert.equal(dockerInvoked, false);
      assert.equal(result.status, "aborted");
      assert.equal(result.preBackupPath, null);
      assert.match(stderr.output(), /Restore aborted/);
    }),
  );

  it(
    "aborts cleanly without invoking Docker in non-TTY mode when --yes is not set",
    withTempWorkspace(async (tmpDir) => {
      const archivePath = path.join(tmpDir, "backups", "backup-latest.archive");
      mkdirSync(path.dirname(archivePath), { recursive: true });
      writeFileSync(archivePath, "valid-archive-bytes");

      let dockerInvoked = false;
      const stdout = createCaptureStream();
      const stderr = createCaptureStream();

      const options = parseRestoreArgs([]);
      const result = await runDbRestore(options, {
        cwd: tmpDir,
        isTTY: false,
        stdout: stdout.stream,
        stderr: stderr.stream,
        execDocker: () => {
          dockerInvoked = true;
          return { status: 0 };
        },
      });

      assert.equal(dockerInvoked, false);
      assert.equal(result.status, "aborted");
      assert.match(stderr.output(), /non-TTY/);
    }),
  );

  it(
    "creates pre-restore safety backup before mongorestore and omits --drop by default",
    withTempWorkspace(async (tmpDir) => {
      const archivePath = path.join(tmpDir, "backups", "backup-latest.archive");
      mkdirSync(path.dirname(archivePath), { recursive: true });
      writeFileSync(archivePath, "valid-archive-bytes");

      const dockerCalls: Array<{ args: string[]; io: DockerExecIO }> = [];
      const stdout = createCaptureStream();
      const stderr = createCaptureStream();

      const options = parseRestoreArgs([]);
      const result = await runDbRestore(options, {
        cwd: tmpDir,
        now: () => new Date("2026-11-28T14:15:16.000Z"),
        stdout: stdout.stream,
        stderr: stderr.stream,
        promptConfirm: async () => "RESTORE",
        execDocker: (args: string[], io: DockerExecIO): DockerExecResult => {
          dockerCalls.push({ args, io });
          if (io.stdoutFile) {
            writeFileSync(io.stdoutFile, "pre-restore-dump-data");
          }
          return { status: 0 };
        },
      });

      const expectedPreBackup = path.join(tmpDir, "backups", "pre-restore-20261128-141516.archive");
      assert.equal(result.status, "restored");
      assert.equal(result.archivePath, archivePath);
      assert.equal(result.preBackupPath, expectedPreBackup);
      assert.equal(existsSync(expectedPreBackup), true);

      assert.equal(dockerCalls.length, 2);
      assert.deepEqual(dockerCalls[0]?.args, [
        "compose",
        "exec",
        "-T",
        "mongo",
        "mongodump",
        "--archive",
      ]);
      assert.equal(dockerCalls[0]?.io.stdoutFile, expectedPreBackup);

      assert.deepEqual(dockerCalls[1]?.args, [
        "compose",
        "exec",
        "-T",
        "mongo",
        "mongorestore",
        "--archive",
      ]);
      assert.equal(dockerCalls[1]?.io.stdinFile, archivePath);
    }),
  );

  it(
    "passes --drop to mongorestore when options.drop is true and verifies pre-backup exists before restore",
    withTempWorkspace(async (tmpDir) => {
      const archivePath = path.join(tmpDir, "backups", "custom.archive");
      mkdirSync(path.dirname(archivePath), { recursive: true });
      writeFileSync(archivePath, "valid-archive-bytes");

      const dockerCalls: Array<{ args: string[]; io: DockerExecIO }> = [];
      let preBackupExistedAtRestoreTime = false;
      const stdout = createCaptureStream();
      const stderr = createCaptureStream();

      const options = parseRestoreArgs([
        "--file",
        "backups/custom.archive",
        "--yes",
        "--drop",
        "--service",
        "mongo-prod",
      ]);
      const expectedPreBackup = path.join(tmpDir, "backups", "pre-restore-20261128-150000.archive");

      const result = await runDbRestore(options, {
        cwd: tmpDir,
        now: () => new Date("2026-11-28T15:00:00.000Z"),
        stdout: stdout.stream,
        stderr: stderr.stream,
        execDocker: (args: string[], io: DockerExecIO): DockerExecResult => {
          dockerCalls.push({ args, io });
          if (io.stdoutFile) {
            writeFileSync(io.stdoutFile, "pre-restore-dump-data");
          }
          if (args.includes("mongorestore")) {
            preBackupExistedAtRestoreTime = existsSync(expectedPreBackup);
          }
          return { status: 0 };
        },
      });

      assert.equal(result.status, "restored");
      assert.equal(preBackupExistedAtRestoreTime, true);
      assert.equal(dockerCalls.length, 2);
      assert.deepEqual(dockerCalls[1]?.args, [
        "compose",
        "exec",
        "-T",
        "mongo-prod",
        "mongorestore",
        "--archive",
        "--drop",
      ]);
    }),
  );

  it(
    "aborts without running mongorestore if pre-backup exits non-zero",
    withTempWorkspace(async (tmpDir) => {
      const archivePath = path.join(tmpDir, "backups", "backup-latest.archive");
      mkdirSync(path.dirname(archivePath), { recursive: true });
      writeFileSync(archivePath, "valid-archive-bytes");

      const dockerCalls: string[][] = [];
      const stdout = createCaptureStream();
      const stderr = createCaptureStream();
      const expectedPreBackup = path.join(tmpDir, "backups", "pre-restore-20261128-160000.archive");

      const options = parseRestoreArgs(["--yes"]);
      await assert.rejects(
        () =>
          runDbRestore(options, {
            cwd: tmpDir,
            now: () => new Date("2026-11-28T16:00:00.000Z"),
            stdout: stdout.stream,
            stderr: stderr.stream,
            execDocker: (args: string[], io: DockerExecIO): DockerExecResult => {
              dockerCalls.push(args);
              if (io.stdoutFile) {
                writeFileSync(io.stdoutFile, "partial-corrupt-data");
              }
              return { status: 1, stderr: "connection refused" };
            },
          }),
        /Pre-restore backup failed/,
      );

      assert.equal(dockerCalls.length, 1);
      assert.equal(dockerCalls[0]?.includes("mongodump"), true);
      assert.equal(existsSync(expectedPreBackup), false);
    }),
  );

  it(
    "aborts without running mongorestore and deletes empty file if pre-backup produces 0 bytes",
    withTempWorkspace(async (tmpDir) => {
      const archivePath = path.join(tmpDir, "backups", "backup-latest.archive");
      mkdirSync(path.dirname(archivePath), { recursive: true });
      writeFileSync(archivePath, "valid-archive-bytes");

      const dockerCalls: string[][] = [];
      const stdout = createCaptureStream();
      const stderr = createCaptureStream();
      const expectedPreBackup = path.join(tmpDir, "backups", "pre-restore-20261128-170000.archive");

      const options = parseRestoreArgs(["--yes"]);
      await assert.rejects(
        () =>
          runDbRestore(options, {
            cwd: tmpDir,
            now: () => new Date("2026-11-28T17:00:00.000Z"),
            stdout: stdout.stream,
            stderr: stderr.stream,
            execDocker: (args: string[], io: DockerExecIO): DockerExecResult => {
              dockerCalls.push(args);
              if (io.stdoutFile) {
                writeFileSync(io.stdoutFile, "");
              }
              return { status: 0 };
            },
          }),
        /empty file \(0 bytes\)/,
      );

      assert.equal(dockerCalls.length, 1);
      assert.equal(dockerCalls[0]?.includes("mongodump"), true);
      assert.equal(existsSync(expectedPreBackup), false);
    }),
  );

  it(
    "skips pre-backup when --skip-pre-backup is passed",
    withTempWorkspace(async (tmpDir) => {
      const archivePath = path.join(tmpDir, "backups", "backup-latest.archive");
      mkdirSync(path.dirname(archivePath), { recursive: true });
      writeFileSync(archivePath, "valid-archive-bytes");

      const dockerCalls: string[][] = [];
      const stdout = createCaptureStream();
      const stderr = createCaptureStream();

      const options = parseRestoreArgs(["--yes", "--skip-pre-backup"]);
      const result = await runDbRestore(options, {
        cwd: tmpDir,
        stdout: stdout.stream,
        stderr: stderr.stream,
        execDocker: (args: string[]): DockerExecResult => {
          dockerCalls.push(args);
          return { status: 0 };
        },
      });

      assert.equal(result.status, "restored");
      assert.equal(result.preBackupPath, null);
      assert.equal(dockerCalls.length, 1);
      assert.equal(dockerCalls[0]?.includes("mongorestore"), true);
    }),
  );
});
