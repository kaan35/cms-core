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
  FormField,
  InputField,
  toast,
} from "@cms/admin-shell";
import { FileKey2, KeyRound, Lock, LockOpen, ShieldAlert, X } from "lucide-react";
import * as React from "react";
import {
  DEFAULT_MAX_KEYFILE_BYTES,
  assertSecureCryptoContext,
  hashKeyfile,
  unlockVaultWithPassword,
  unlockVaultWithRecoveryKey,
  type VaultCryptoMeta,
} from "../crypto/vaultCrypto";

export interface VaultUnlockScreenProps {
  meta: VaultCryptoMeta;
  onUnlocked: (dek: CryptoKey) => void;
}

export function VaultUnlockScreen({ meta, onUnlocked }: VaultUnlockScreenProps) {
  const [useRecoveryKey, setUseRecoveryKey] = React.useState(false);
  const [masterPassword, setMasterPassword] = React.useState("");
  const [recoveryKey, setRecoveryKey] = React.useState("");
  const [keyfileBytes, setKeyfileBytes] = React.useState<Uint8Array | null>(null);
  const [keyfileName, setKeyfileName] = React.useState<string | null>(null);
  const [keyfileFingerprint, setKeyfileFingerprint] = React.useState<string | null>(null);
  const [fieldError, setFieldError] = React.useState<string | null>(null);
  const [isUnlocking, setIsUnlocking] = React.useState(false);
  const fileInputRef = React.useRef<HTMLInputElement>(null);
  const keyfileBytesRef = React.useRef<Uint8Array | null>(null);

  React.useEffect(() => {
    return () => {
      keyfileBytesRef.current?.fill(0);
      keyfileBytesRef.current = null;
    };
  }, []);

  const cryptoContextError = React.useMemo(() => {
    try {
      assertSecureCryptoContext();
      return null;
    } catch (err: unknown) {
      return err instanceof Error
        ? err.message
        : "WebCrypto SubtleCrypto requires a secure HTTPS or localhost context.";
    }
  }, []);

  const clearKeyfile = () => {
    keyfileBytes?.fill(0);
    keyfileBytesRef.current?.fill(0);
    keyfileBytesRef.current = null;
    setKeyfileBytes(null);
    setKeyfileName(null);
    setKeyfileFingerprint(null);
    if (fileInputRef.current) {
      fileInputRef.current.value = "";
    }
  };

  const handleKeyfileChange = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    if (!file) {
      return;
    }
    let bytes: Uint8Array | null = null;
    try {
      const buffer = await file.arrayBuffer();
      bytes = new Uint8Array(buffer);
      const info = await hashKeyfile(bytes, DEFAULT_MAX_KEYFILE_BYTES);
      keyfileBytesRef.current?.fill(0);
      keyfileBytesRef.current = bytes;
      setKeyfileBytes(bytes);
      setKeyfileName(file.name);
      setKeyfileFingerprint(info.fingerprint);
    } catch (err: unknown) {
      bytes?.fill(0);
      clearKeyfile();
      toast.error(err instanceof Error && err.message ? err.message : "Unable to read keyfile.");
    }
  };

  const handleToggleMode = () => {
    setFieldError(null);
    setUseRecoveryKey((prev) => !prev);
  };

  const handleSubmit = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setFieldError(null);

    if (cryptoContextError) {
      toast.error(cryptoContextError);
      return;
    }

    setIsUnlocking(true);
    try {
      const dek = useRecoveryKey
        ? await unlockVaultWithRecoveryKey(meta, recoveryKey)
        : await unlockVaultWithPassword(meta, masterPassword, keyfileBytes ?? undefined);

      setMasterPassword("");
      setRecoveryKey("");
      clearKeyfile();
      onUnlocked(dek);
    } catch (err: unknown) {
      const rawMessage = err instanceof Error ? err.message.trim() : "";
      const isDecryptError =
        !rawMessage ||
        (err instanceof Error && err.name === "OperationError") ||
        rawMessage.toLowerCase().includes("decrypt");
      const message = isDecryptError
        ? useRecoveryKey
          ? "Invalid recovery key. Please check and try again."
          : meta.hasKeyfile
            ? "Invalid master password or keyfile. Please try again."
            : "Invalid master password. Please try again."
        : rawMessage;
      setFieldError(message);
      toast.error(message);
    } finally {
      setIsUnlocking(false);
    }
  };

  if (cryptoContextError) {
    return (
      <Card className="mx-auto max-w-md border-destructive/40">
        <CardHeader>
          <CardTitle className="flex items-center gap-2 text-destructive">
            <ShieldAlert className="size-5 shrink-0" />
            Secure Context Required
          </CardTitle>
          <CardDescription>
            Zero-Knowledge Vault encryption cannot run in an insecure browser context.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <p className="rounded-lg border border-destructive/30 bg-destructive/10 p-3 text-xs text-destructive">
            {cryptoContextError}
          </p>
        </CardContent>
      </Card>
    );
  }

  const canSubmit = useRecoveryKey
    ? recoveryKey.trim().length > 0
    : masterPassword.length > 0 && (!meta.hasKeyfile || keyfileBytes !== null);

  return (
    <Card className="mx-auto max-w-md">
      <form onSubmit={handleSubmit} className="flex flex-col gap-6">
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            {useRecoveryKey ? (
              <KeyRound className="size-5 text-primary" />
            ) : (
              <Lock className="size-5 text-primary" />
            )}
            {useRecoveryKey ? "Unlock with Recovery Key" : "Unlock Vault"}
          </CardTitle>
          <CardDescription>
            {useRecoveryKey
              ? "Enter your 64-character recovery key to decrypt your vault."
              : "Enter your master password to decrypt your vault locally."}
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-5">
          {useRecoveryKey ? (
            <InputField
              label="Recovery Key"
              type="text"
              autoComplete="off"
              spellCheck={false}
              autoFocus
              required
              placeholder="XXXXXXXX-XXXXXXXX-..."
              value={recoveryKey}
              onChange={(e) => {
                setRecoveryKey(e.target.value);
                if (fieldError) setFieldError(null);
              }}
              error={fieldError ?? undefined}
            />
          ) : (
            <>
              <InputField
                label="Master Password"
                type="password"
                autoComplete="current-password"
                autoFocus
                required
                value={masterPassword}
                onChange={(e) => {
                  setMasterPassword(e.target.value);
                  if (fieldError) setFieldError(null);
                }}
                error={fieldError ?? undefined}
              />
              {meta.hasKeyfile && (
                <FormField
                  label="Keyfile"
                  required
                  hint={
                    meta.keyfileFingerprint ? `Expected: ${meta.keyfileFingerprint}` : "Required"
                  }
                >
                  <div className="flex items-center gap-2">
                    <input
                      ref={fileInputRef}
                      type="file"
                      required
                      onChange={handleKeyfileChange}
                      className="block w-full text-xs text-muted-foreground file:mr-3 file:rounded-lg file:border file:border-border file:bg-muted file:px-3 file:py-1.5 file:text-xs file:font-medium file:text-foreground hover:file:bg-muted/80"
                    />
                    {keyfileName && (
                      <Button
                        variant="ghost"
                        size="icon-sm"
                        onClick={clearKeyfile}
                        aria-label="Clear keyfile"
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
              )}
            </>
          )}
        </CardContent>
        <CardFooter className="justify-between gap-2">
          <Button
            variant="ghost"
            size="sm"
            onClick={handleToggleMode}
            disabled={isUnlocking}
            iconStart={
              useRecoveryKey ? <Lock className="size-3.5" /> : <KeyRound className="size-3.5" />
            }
          >
            {useRecoveryKey ? "Use Master Password" : "Use Recovery Key"}
          </Button>
          <Button
            type="submit"
            loading={isUnlocking}
            disabled={!canSubmit}
            iconStart={<LockOpen className="size-4" />}
          >
            Unlock
          </Button>
        </CardFooter>
      </form>
    </Card>
  );
}
