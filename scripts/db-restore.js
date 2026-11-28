import { spawnSync } from "node:child_process";
import { closeSync, mkdirSync, openSync, statSync, unlinkSync } from "node:fs";
import path from "node:path";
import { createInterface } from "node:readline/promises";
import { pathToFileURL } from "node:url";

const DEFAULT_ARCHIVE_FILE = "backups/backup-latest.archive";
const DEFAULT_SERVICE = "mongo";
const SERVICE_NAME_PATTERN = /^[a-zA-Z0-9_-]+$/;
const CONFIRMATION_TOKEN = "RESTORE";

const HELP_TEXT = `Usage: node scripts/db-restore.js [options]

Safely restore a MongoDB archive into the Docker Compose database container.
By default, prompts for confirmation ("RESTORE") and creates a pre-restore
safety backup under backups/pre-restore-<timestamp>.archive before restoring.

Options:
  -f, --file <path>      Archive file to restore (default: ${DEFAULT_ARCHIVE_FILE})
  --service <name>       Docker Compose MongoDB service name (default: ${DEFAULT_SERVICE})
  --drop                 Drop existing collections before restoring (passes --drop)
  --yes, --force         Skip interactive confirmation prompt
  --skip-pre-backup      Skip automatic pre-restore safety backup
  --dry-run              Validate archive and print planned actions without modifying DB
  -h, --help             Show this help message
`;

/**
 * Validates that a Docker Compose service name contains only safe characters.
 * @param {string} service
 */
function validateServiceName(service) {
  if (!service || !SERVICE_NAME_PATTERN.test(service)) {
    throw new Error(
      `Invalid service name "${service}". Service name must match ${SERVICE_NAME_PATTERN.source}.`,
    );
  }
}

/**
 * Parses CLI arguments for the database restore script.
 * @param {string[]} argv
 */
export function parseRestoreArgs(argv) {
  const options = {
    file: DEFAULT_ARCHIVE_FILE,
    yes: false,
    drop: false,
    skipPreBackup: false,
    dryRun: false,
    service: DEFAULT_SERVICE,
    help: false,
  };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];

    if (arg === "--help" || arg === "-h") {
      options.help = true;
    } else if (arg === "--yes" || arg === "--force") {
      options.yes = true;
    } else if (arg === "--drop") {
      options.drop = true;
    } else if (arg === "--skip-pre-backup") {
      options.skipPreBackup = true;
    } else if (arg === "--dry-run") {
      options.dryRun = true;
    } else if (arg === "--file" || arg === "-f") {
      const value = argv[i + 1];
      if (!value || value.startsWith("-")) {
        throw new Error(`Missing value for ${arg}.`);
      }
      options.file = value;
      i += 1;
    } else if (arg.startsWith("--file=")) {
      const value = arg.slice("--file=".length);
      if (!value) {
        throw new Error("Missing value for --file.");
      }
      options.file = value;
    } else if (arg === "--service") {
      const value = argv[i + 1];
      if (!value || value.startsWith("-")) {
        throw new Error("Missing value for --service.");
      }
      validateServiceName(value);
      options.service = value;
      i += 1;
    } else if (arg.startsWith("--service=")) {
      const value = arg.slice("--service=".length);
      validateServiceName(value);
      options.service = value;
    } else {
      throw new Error(`Unknown argument: "${arg}". Run with --help for usage.`);
    }
  }

  return options;
}

/**
 * Validates that the target archive file exists, is a regular file, and is non-empty.
 * @param {string} filePath
 * @param {string} [cwd]
 */
export function validateArchiveFile(filePath, cwd = process.cwd()) {
  if (!filePath || !filePath.trim()) {
    throw new Error("Archive file path must not be empty.");
  }

  const resolvedPath = path.resolve(cwd, filePath);

  let stats;
  try {
    stats = statSync(resolvedPath);
  } catch {
    throw new Error(`Archive file not found: ${resolvedPath}`);
  }

  if (!stats.isFile()) {
    throw new Error(`Archive path is not a regular file: ${resolvedPath}`);
  }

  if (stats.size === 0) {
    throw new Error(`Archive file is empty (0 bytes): ${resolvedPath}`);
  }

  return {
    resolvedPath,
    sizeBytes: stats.size,
  };
}

/**
 * Formats a Date as YYYYMMDD-HHMMSS (UTC) for deterministic backup filenames.
 * @param {Date} [date]
 */
export function formatTimestamp(date = new Date()) {
  const year = String(date.getUTCFullYear());
  const month = String(date.getUTCMonth() + 1).padStart(2, "0");
  const day = String(date.getUTCDate()).padStart(2, "0");
  const hours = String(date.getUTCHours()).padStart(2, "0");
  const minutes = String(date.getUTCMinutes()).padStart(2, "0");
  const seconds = String(date.getUTCSeconds()).padStart(2, "0");
  return `${year}${month}${day}-${hours}${minutes}${seconds}`;
}

/**
 * Default Docker executor using spawnSync with shell disabled.
 * @param {string[]} args
 * @param {{ stdoutFile?: string; stdinFile?: string; cwd?: string }} io
 */
function defaultExecDocker(args, io) {
  let fd = null;
  try {
    /** @type {import("node:child_process").StdioOptions} */
    let stdio;
    if (io.stdoutFile) {
      fd = openSync(io.stdoutFile, "w");
      stdio = ["ignore", fd, "pipe"];
    } else if (io.stdinFile) {
      fd = openSync(io.stdinFile, "r");
      stdio = [fd, "pipe", "pipe"];
    } else {
      stdio = ["ignore", "pipe", "pipe"];
    }

    const result = spawnSync("docker", args, {
      cwd: io.cwd,
      shell: false,
      stdio,
    });

    return {
      status: result.status,
      stderr: result.stderr ? result.stderr.toString("utf8") : "",
      error: result.error,
    };
  } finally {
    if (fd !== null) {
      closeSync(fd);
    }
  }
}

/**
 * Prompts the user interactively via readline/promises.
 * @param {string} question
 */
async function defaultPromptConfirm(question) {
  const rl = createInterface({
    input: process.stdin,
    output: process.stderr,
  });
  try {
    return await rl.question(question);
  } finally {
    rl.close();
  }
}

/**
 * Removes a partial or empty backup file if present.
 * @param {string} filePath
 */
function removeFileQuietly(filePath) {
  try {
    unlinkSync(filePath);
  } catch {
    // Ignore cleanup errors if the file was never created.
  }
}

/**
 * Runs the safe database restore workflow.
 * @param {{
 *   file: string;
 *   yes: boolean;
 *   drop: boolean;
 *   skipPreBackup: boolean;
 *   dryRun: boolean;
 *   service: string;
 *   help?: boolean;
 * }} options
 * @param {{
 *   execDocker?: (args: string[], io: { stdoutFile?: string; stdinFile?: string; cwd?: string }) => { status: number | null; stderr?: string; error?: Error } | Promise<{ status: number | null; stderr?: string; error?: Error }>;
 *   promptConfirm?: (question: string) => Promise<string> | string;
 *   cwd?: string;
 *   stdout?: { write: (chunk: string) => unknown };
 *   stderr?: { write: (chunk: string) => unknown };
 *   now?: () => Date;
 *   isTTY?: boolean;
 * }} [deps]
 */
export async function runDbRestore(options, deps = {}) {
  const cwd = deps.cwd ?? process.cwd();
  const stdout = deps.stdout ?? process.stdout;
  const stderr = deps.stderr ?? process.stderr;
  const now = deps.now ?? (() => new Date());
  const execDocker = deps.execDocker ?? defaultExecDocker;

  validateServiceName(options.service);

  const { resolvedPath: archivePath, sizeBytes } = validateArchiveFile(options.file, cwd);

  const preBackupPath = options.skipPreBackup
    ? null
    : path.resolve(cwd, "backups", `pre-restore-${formatTimestamp(now())}.archive`);

  const dumpArgs = ["compose", "exec", "-T", options.service, "mongodump", "--archive"];
  const restoreArgs = [
    "compose",
    "exec",
    "-T",
    options.service,
    "mongorestore",
    "--archive",
    ...(options.drop ? ["--drop"] : []),
  ];

  if (options.dryRun) {
    stdout.write(`[dry-run] Archive validated: ${archivePath} (${sizeBytes} bytes)\n`);
    if (preBackupPath) {
      stdout.write(
        `[dry-run] Step 1 (pre-backup): docker ${dumpArgs.join(" ")} > ${preBackupPath}\n`,
      );
    } else {
      stdout.write("[dry-run] Step 1 (pre-backup): skipped (--skip-pre-backup)\n");
    }
    stdout.write(`[dry-run] Step 2 (restore): docker ${restoreArgs.join(" ")} < ${archivePath}\n`);
    return {
      status: "dry-run",
      archivePath,
      preBackupPath,
    };
  }

  if (!options.yes) {
    const canPrompt =
      deps.isTTY === false ? false : Boolean(deps.promptConfirm || process.stdin.isTTY);
    if (!canPrompt) {
      stderr.write(
        "Error: Interactive confirmation is required in non-TTY environments. Re-run with --yes to confirm.\n",
      );
      return {
        status: "aborted",
        archivePath,
        preBackupPath: null,
      };
    }

    const promptFn = deps.promptConfirm ?? defaultPromptConfirm;
    stderr.write(
      `WARNING: About to restore database service "${options.service}" from ${archivePath} (${sizeBytes} bytes)${options.drop ? " with --drop (existing collections will be dropped)" : ""}.\n`,
    );
    const answer = await promptFn(`Type "${CONFIRMATION_TOKEN}" to proceed: `);
    if (answer.trim() !== CONFIRMATION_TOKEN) {
      stderr.write("Restore aborted. No database changes were made.\n");
      return {
        status: "aborted",
        archivePath,
        preBackupPath: null,
      };
    }
  }

  if (preBackupPath) {
    mkdirSync(path.dirname(preBackupPath), { recursive: true });
    stdout.write(`Creating pre-restore safety backup: ${preBackupPath}\n`);

    const backupResult = await execDocker(dumpArgs, {
      stdoutFile: preBackupPath,
      cwd,
    });

    if (backupResult.error || backupResult.status !== 0) {
      removeFileQuietly(preBackupPath);
      const detail =
        backupResult.error?.message ||
        backupResult.stderr?.trim() ||
        `exit code ${String(backupResult.status)}`;
      throw new Error(
        `Pre-restore backup failed (${detail}). Aborting restore before modifying the database.`,
      );
    }

    let backupSize;
    try {
      const backupStats = statSync(preBackupPath);
      backupSize = backupStats.isFile() ? backupStats.size : 0;
    } catch {
      backupSize = 0;
    }

    if (backupSize === 0) {
      removeFileQuietly(preBackupPath);
      throw new Error(
        "Pre-restore backup produced an empty file (0 bytes). Aborting restore before modifying the database.",
      );
    }

    stdout.write(`Pre-restore backup saved (${backupSize} bytes): ${preBackupPath}\n`);
  }

  stdout.write(`Restoring database service "${options.service}" from ${archivePath}...\n`);
  const restoreResult = await execDocker(restoreArgs, {
    stdinFile: archivePath,
    cwd,
  });

  if (restoreResult.error || restoreResult.status !== 0) {
    const detail =
      restoreResult.error?.message ||
      restoreResult.stderr?.trim() ||
      `exit code ${String(restoreResult.status)}`;
    const recoveryHint = preBackupPath
      ? ` Pre-restore safety backup is available at: ${preBackupPath}`
      : "";
    throw new Error(`Database restore failed (${detail}).${recoveryHint}`);
  }

  stdout.write(`Database restored successfully from ${archivePath}\n`);
  return {
    status: "restored",
    archivePath,
    preBackupPath,
  };
}

async function main() {
  const options = parseRestoreArgs(process.argv.slice(2));
  if (options.help) {
    process.stdout.write(HELP_TEXT);
    return;
  }

  const result = await runDbRestore(options);
  if (result.status === "aborted") {
    process.exitCode = 1;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  main().catch((err) => {
    const message = err instanceof Error ? err.message : String(err);
    process.stderr.write(`Error: ${message}\n`);
    process.exitCode = 1;
  });
}
