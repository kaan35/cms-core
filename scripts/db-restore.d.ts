export interface RestoreOptions {
  file: string;
  yes: boolean;
  drop: boolean;
  skipPreBackup: boolean;
  dryRun: boolean;
  service: string;
  help: boolean;
}

export interface ValidatedArchive {
  resolvedPath: string;
  sizeBytes: number;
}

export interface DockerExecIO {
  stdoutFile?: string;
  stdinFile?: string;
  cwd?: string;
}

export interface DockerExecResult {
  status: number | null;
  stderr?: string;
  error?: Error | undefined;
}

export interface OutputStream {
  write(chunk: string): unknown;
}

export interface RestoreDeps {
  execDocker?: (
    args: string[],
    io: DockerExecIO,
  ) => DockerExecResult | Promise<DockerExecResult>;
  promptConfirm?: (question: string) => Promise<string> | string;
  cwd?: string;
  stdout?: OutputStream;
  stderr?: OutputStream;
  now?: () => Date;
  isTTY?: boolean;
}

export interface RestoreResult {
  status: "dry-run" | "aborted" | "restored";
  archivePath: string;
  preBackupPath: string | null;
}

export function parseRestoreArgs(argv: string[]): RestoreOptions;
export function validateArchiveFile(filePath: string, cwd?: string): ValidatedArchive;
export function formatTimestamp(date?: Date): string;
export function runDbRestore(
  options: RestoreOptions,
  deps?: RestoreDeps,
): Promise<RestoreResult>;
