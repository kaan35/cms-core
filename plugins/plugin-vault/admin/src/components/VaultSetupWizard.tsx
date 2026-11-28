"use client";

import {
  Badge,
  Button,
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
  Checkbox,
  FormField,
  InputField,
  api,
  toast,
} from "@cms/admin-shell";
import { ArrowRight, Check, Copy, FileKey2, KeyRound, ShieldCheck, X } from "lucide-react";
import * as React from "react";
import {
  DEFAULT_MAX_KEYFILE_BYTES,
  MIN_MASTER_PASSWORD_LENGTH,
  assertSecureCryptoContext,
  hashKeyfile,
  initializeVaultCrypto,
  validateMasterPasswordStrength,
} from "../crypto/vaultCrypto";
import { copySecretWithAutoClear } from "../crypto/vaultRuntime";
import type { CachedVaultMeta } from "../crypto/vaultStorage";

export interface VaultSetupWizardProps {
  onInitialized: (meta: CachedVaultMeta, dek: CryptoKey) => void;
}

interface RecoveryStepState {
  meta: CachedVaultMeta;
  dek: CryptoKey;
  recoveryKey: string;
}

export function VaultSetupWizard({ onInitialized }: VaultSetupWizardProps) {
  const [masterPassword, setMasterPassword] = React.useState("");
  const [confirmPassword, setConfirmPassword] = React.useState("");
  const [keyfileBytes, setKeyfileBytes] = React.useState<Uint8Array | null>(null);
  const [keyfileName, setKeyfileName] = React.useState<string | null>(null);
  const [keyfileFingerprint, setKeyfileFingerprint] = React.useState<string | null>(null);
  const [error, setError] = React.useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = React.useState(false);
  const [recoveryState, setRecoveryState] = React.useState<RecoveryStepState | null>(null);
  const [copiedRecovery, setCopiedRecovery] = React.useState(false);
  const [confirmedSaved, setConfirmedSaved] = React.useState(false);
  const fileInputRef = React.useRef<HTMLInputElement>(null);
  const keyfileBytesRef = React.useRef<Uint8Array | null>(null);
  const recoveryClipboardCancelRef = React.useRef<(() => void) | null>(null);

  React.useEffect(() => {
    return () => {
      keyfileBytesRef.current?.fill(0);
      keyfileBytesRef.current = null;
    };
  }, []);

  const strength = React.useMemo(
    () => validateMasterPasswordStrength(masterPassword),
    [masterPassword],
  );
  const passwordsMatch = confirmPassword.length > 0 && masterPassword === confirmPassword;

  const clearKeyfile = () => {
    keyfileBytes?.fill(0);
    keyfileBytesRef.current?.fill(0);
    keyfileBytesRef.current = null;
    setKeyfileBytes(null);
    setKeyfileName(null);
    setKeyfileFingerprint(null);
    if (fileInputRef.current) fileInputRef.current.value = "";
  };

  const handleKeyfileChange = async (event: React.ChangeEvent<HTMLInputElement>) => {
    setError(null);
    const file = event.target.files?.[0];
    if (!file) return;
    let bytes: Uint8Array | null = null;
    try {
      bytes = new Uint8Array(await file.arrayBuffer());
      const info = await hashKeyfile(bytes, DEFAULT_MAX_KEYFILE_BYTES);
      keyfileBytesRef.current?.fill(0);
      keyfileBytesRef.current = bytes;
      setKeyfileBytes(bytes);
      setKeyfileName(file.name);
      setKeyfileFingerprint(info.fingerprint);
    } catch (err: unknown) {
      bytes?.fill(0);
      clearKeyfile();
      setError(err instanceof Error ? err.message : "Failed to process keyfile.");
    }
  };

  const handleInitialize = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setError(null);
    try {
      assertSecureCryptoContext();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : "Secure WebCrypto context is required.");
      return;
    }
    if (!strength.valid) {
      setError(strength.reason ?? "Master password does not meet strength requirements.");
      return;
    }
    if (masterPassword !== confirmPassword) {
      setError("Master password and confirmation do not match.");
      return;
    }
    setIsSubmitting(true);
    try {
      const initialized = await initializeVaultCrypto(
        masterPassword,
        keyfileBytes ? { keyfileBytes } : undefined,
      );
      const response = await api.post<{ meta: CachedVaultMeta }>(
        "/vault/meta/init",
        initialized.meta,
      );
      const savedMeta: CachedVaultMeta = response?.meta ?? { ...initialized.meta, metaRevision: 1 };
      setMasterPassword("");
      setConfirmPassword("");
      clearKeyfile();
      setRecoveryState({
        meta: savedMeta,
        dek: initialized.dek,
        recoveryKey: initialized.recoveryKey,
      });
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : "Failed to initialize Zero-Knowledge Vault.");
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleCopyRecoveryKey = async () => {
    if (!recoveryState) return;
    try {
      recoveryClipboardCancelRef.current?.();
      recoveryClipboardCancelRef.current = null;
      const cancel = await copySecretWithAutoClear(recoveryState.recoveryKey, 30);
      recoveryClipboardCancelRef.current = cancel;
      setCopiedRecovery(true);
      toast.success("Recovery key copied (clears in 30s).");
    } catch {
      toast.error("Unable to access clipboard. Please copy the recovery key manually.");
    }
  };

  const handleFinish = () => {
    if (!recoveryState || !confirmedSaved) return;
    const { meta, dek } = recoveryState;
    setRecoveryState(null);
    onInitialized(meta, dek);
  };

  if (recoveryState) {
    return (
      <Card className="mx-auto max-w-lg">
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <ShieldCheck className="size-5 text-primary" />
            Save Your Recovery Key
          </CardTitle>
          <CardDescription>
            Shown once. Store it offline to recover your vault if you lose your password or keyfile.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="rounded-lg border border-border bg-muted/40 p-4 space-y-3">
            <code className="block break-all font-mono text-xs text-foreground select-all">
              {recoveryState.recoveryKey}
            </code>
            <Button
              variant="outline"
              size="sm"
              onClick={handleCopyRecoveryKey}
              iconStart={
                copiedRecovery ? <Check className="size-3.5" /> : <Copy className="size-3.5" />
              }
            >
              {copiedRecovery ? "Copied" : "Copy Recovery Key"}
            </Button>
          </div>
          <label className="flex items-start gap-2.5 cursor-pointer select-none text-xs text-foreground">
            <Checkbox
              id="vault-recovery-saved"
              checked={confirmedSaved}
              onCheckedChange={setConfirmedSaved}
              className="mt-0.5"
            />
            <span>I have saved my recovery key in a secure location.</span>
          </label>
        </CardContent>
        <CardFooter className="justify-end">
          <Button
            disabled={!confirmedSaved}
            iconEnd={<ArrowRight className="size-4" />}
            onClick={handleFinish}
          >
            Continue to Vault
          </Button>
        </CardFooter>
      </Card>
    );
  }

  const strengthVariant =
    strength.score === "strong"
      ? "default"
      : strength.score === "fair"
        ? "secondary"
        : "destructive";

  return (
    <Card className="mx-auto max-w-lg">
      <form onSubmit={handleInitialize} className="flex flex-col gap-6">
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <KeyRound className="size-5 text-primary" />
            Initialize Zero-Knowledge Vault
          </CardTitle>
          <CardDescription>
            Secrets are encrypted in your browser. The server never receives your master password.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-5">
          <div className="space-y-2">
            <InputField
              label="Master Password"
              type="password"
              autoComplete="new-password"
              autoFocus
              required
              placeholder={`Minimum ${MIN_MASTER_PASSWORD_LENGTH} characters`}
              value={masterPassword}
              onChange={(e) => setMasterPassword(e.target.value)}
            />
            {masterPassword.length > 0 && (
              <div className="flex items-center justify-between gap-2 text-xs">
                <Badge variant={strengthVariant}>Strength: {strength.score}</Badge>
                {strength.reason && (
                  <span className="text-destructive text-right">{strength.reason}</span>
                )}
              </div>
            )}
          </div>
          <InputField
            label="Confirm Master Password"
            type="password"
            autoComplete="new-password"
            required
            value={confirmPassword}
            onChange={(e) => setConfirmPassword(e.target.value)}
            error={
              confirmPassword.length > 0 && !passwordsMatch ? "Passwords do not match." : undefined
            }
          />
          <FormField label="Optional Keyfile" hint="Max 1 MB">
            <div className="flex items-center gap-2">
              <input
                ref={fileInputRef}
                type="file"
                onChange={handleKeyfileChange}
                className="block w-full text-xs text-muted-foreground file:mr-3 file:rounded-lg file:border file:border-border file:bg-muted file:px-3 file:py-1.5 file:text-xs file:font-medium file:text-foreground hover:file:bg-muted/80"
              />
              {keyfileName && (
                <Button
                  variant="ghost"
                  size="icon-sm"
                  onClick={clearKeyfile}
                  aria-label="Remove keyfile"
                >
                  <X className="size-3.5" />
                </Button>
              )}
            </div>
            {keyfileFingerprint && (
              <div className="flex items-center gap-1.5 pt-1 text-xs text-muted-foreground">
                <FileKey2 className="size-3.5 text-primary shrink-0" />
                <span className="truncate">{keyfileName}</span>
                <Badge variant="outline" className="font-mono text-xs">
                  {keyfileFingerprint}
                </Badge>
              </div>
            )}
          </FormField>
          {error && (
            <div className="rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2 text-xs text-destructive">
              {error}
            </div>
          )}
        </CardContent>
        <CardFooter className="justify-end">
          <Button
            type="submit"
            loading={isSubmitting}
            disabled={!strength.valid || !passwordsMatch}
            iconStart={<ShieldCheck className="size-4" />}
          >
            Create Vault
          </Button>
        </CardFooter>
      </form>
    </Card>
  );
}
