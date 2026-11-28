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
  Skeleton,
  api,
  toast,
  useApi,
} from "@cms/admin-shell";
import { AlertCircle, FileKey2, KeyRound, Lock, RefreshCw, X } from "lucide-react";
import * as React from "react";
import {
  DEFAULT_MAX_KEYFILE_BYTES,
  MIN_MASTER_PASSWORD_LENGTH,
  assertSecureCryptoContext,
  hashKeyfile,
  rewrapVaultDek,
  validateMasterPasswordStrength,
} from "../crypto/vaultCrypto";
import { createVaultStorage, type CachedVaultMeta } from "../crypto/vaultStorage";
import { lockVaultSession } from "./vaultSessionStore";

interface VaultMetaResponse {
  initialized: boolean;
  meta?: CachedVaultMeta;
}

interface KeyfileSelection {
  bytes: Uint8Array | null;
  name: string | null;
  fingerprint: string | null;
}

const EMPTY_KEYFILE: KeyfileSelection = { bytes: null, name: null, fingerprint: null };

function KeyfilePicker({
  label,
  hint,
  required,
  inputRef,
  selection,
  onChange,
  onClear,
}: {
  label: string;
  hint: string;
  required?: boolean;
  inputRef: React.RefObject<HTMLInputElement | null>;
  selection: KeyfileSelection;
  onChange: (e: React.ChangeEvent<HTMLInputElement>) => void;
  onClear: () => void;
}) {
  return (
    <FormField label={label} required={required} hint={hint}>
      <div className="flex items-center gap-2">
        <input
          ref={inputRef}
          type="file"
          required={required}
          onChange={onChange}
          className="block w-full text-xs text-muted-foreground file:mr-3 file:rounded-lg file:border file:border-border file:bg-muted file:px-3 file:py-1.5 file:text-xs file:font-medium file:text-foreground hover:file:bg-muted/80"
        />
        {selection.name && (
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            onClick={onClear}
            aria-label={`Clear ${label}`}
          >
            <X className="size-3.5" />
          </Button>
        )}
      </div>
      {selection.fingerprint && (
        <div className="flex items-center gap-1.5 pt-1 text-xs text-muted-foreground">
          <FileKey2 className="size-3.5 text-primary shrink-0" />
          <span className="truncate">{selection.name}</span>
          <Badge variant="outline" className="font-mono text-xs">
            {selection.fingerprint}
          </Badge>
        </div>
      )}
    </FormField>
  );
}

export function VaultChangeMasterPasswordCard() {
  const { data, isLoading, error, mutate } = useApi<VaultMetaResponse>("/vault/meta");
  const [currentPassword, setCurrentPassword] = React.useState("");
  const [newPassword, setNewPassword] = React.useState("");
  const [confirmPassword, setConfirmPassword] = React.useState("");
  const [currentKeyfile, setCurrentKeyfile] = React.useState<KeyfileSelection>(EMPTY_KEYFILE);
  const [newKeyfile, setNewKeyfile] = React.useState<KeyfileSelection>(EMPTY_KEYFILE);
  const [fieldError, setFieldError] = React.useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = React.useState(false);
  const currentKeyfileRef = React.useRef<HTMLInputElement>(null);
  const newKeyfileRef = React.useRef<HTMLInputElement>(null);
  const currentKeyfileBytesRef = React.useRef<Uint8Array | null>(null);
  const newKeyfileBytesRef = React.useRef<Uint8Array | null>(null);

  React.useEffect(() => {
    return () => {
      currentKeyfileBytesRef.current?.fill(0);
      currentKeyfileBytesRef.current = null;
      newKeyfileBytesRef.current?.fill(0);
      newKeyfileBytesRef.current = null;
    };
  }, []);

  const strength = React.useMemo(() => validateMasterPasswordStrength(newPassword), [newPassword]);
  const passwordsMatch = confirmPassword.length > 0 && newPassword === confirmPassword;

  const clearKeyfile = (
    selection: KeyfileSelection,
    setter: React.Dispatch<React.SetStateAction<KeyfileSelection>>,
    ref: React.RefObject<HTMLInputElement | null>,
    bytesRef: React.RefObject<Uint8Array | null>,
  ) => {
    selection.bytes?.fill(0);
    bytesRef.current?.fill(0);
    bytesRef.current = null;
    setter(EMPTY_KEYFILE);
    if (ref.current) ref.current.value = "";
  };

  const handleKeyfileChange = async (
    event: React.ChangeEvent<HTMLInputElement>,
    setter: React.Dispatch<React.SetStateAction<KeyfileSelection>>,
    ref: React.RefObject<HTMLInputElement | null>,
    bytesRef: React.RefObject<Uint8Array | null>,
  ) => {
    setFieldError(null);
    const file = event.target.files?.[0];
    if (!file) return;
    let bytes: Uint8Array | null = null;
    try {
      bytes = new Uint8Array(await file.arrayBuffer());
      const info = await hashKeyfile(bytes, DEFAULT_MAX_KEYFILE_BYTES);
      bytesRef.current?.fill(0);
      bytesRef.current = bytes;
      setter({ bytes, name: file.name, fingerprint: info.fingerprint });
    } catch (err: unknown) {
      bytes?.fill(0);
      bytesRef.current?.fill(0);
      bytesRef.current = null;
      setter(EMPTY_KEYFILE);
      if (ref.current) ref.current.value = "";
      toast.error(err instanceof Error && err.message ? err.message : "Failed to read keyfile.");
    }
  };

  if (isLoading) return <Skeleton className="h-56 w-full rounded-xl" />;

  if (error) {
    return (
      <Card>
        <CardHeader>
          <div className="flex items-center gap-2 text-destructive">
            <AlertCircle className="size-4" />
            <CardTitle>Failed to load Vault status</CardTitle>
          </div>
          <CardDescription>
            {error instanceof Error ? error.message : "Unable to load vault metadata."}
          </CardDescription>
        </CardHeader>
        <CardFooter>
          <Button
            type="button"
            variant="outline"
            iconStart={<RefreshCw />}
            onClick={() => void mutate()}
          >
            Retry
          </Button>
        </CardFooter>
      </Card>
    );
  }

  const meta = data?.initialized ? (data.meta ?? null) : null;
  if (!meta) {
    return (
      <Card>
        <CardHeader>
          <div className="flex items-center gap-2.5">
            <KeyRound className="size-4 text-primary" />
            <div>
              <CardTitle>Change Master Password</CardTitle>
              <CardDescription>
                Initialize your vault on the Password Vault page before changing your master
                password.
              </CardDescription>
            </div>
          </div>
        </CardHeader>
      </Card>
    );
  }

  const canSubmit =
    currentPassword.length > 0 &&
    (!meta.hasKeyfile || currentKeyfile.bytes !== null) &&
    strength.valid &&
    passwordsMatch;

  const handleSubmit = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setFieldError(null);
    try {
      assertSecureCryptoContext();
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : "Secure WebCrypto context is required.";
      setFieldError(message);
      toast.error(message);
      return;
    }

    setIsSubmitting(true);
    try {
      const updated = await rewrapVaultDek(meta, currentPassword, newPassword, {
        ...(currentKeyfile.bytes ? { currentKeyfileBytes: currentKeyfile.bytes } : {}),
        ...(newKeyfile.bytes ? { newKeyfileBytes: newKeyfile.bytes } : {}),
      });
      await api.put("/vault/meta", {
        expectedMetaRevision: meta.metaRevision,
        kdf: updated.kdf,
        kdfIterations: updated.kdfIterations,
        saltBase64: updated.saltBase64,
        wrappedDek: updated.wrappedDek,
        hasKeyfile: updated.hasKeyfile,
        keyfileFingerprint: updated.keyfileFingerprint ?? null,
      });
      lockVaultSession(true);
      await createVaultStorage(meta.vaultId).clearSessionKey();
      setCurrentPassword("");
      setNewPassword("");
      setConfirmPassword("");
      clearKeyfile(currentKeyfile, setCurrentKeyfile, currentKeyfileRef, currentKeyfileBytesRef);
      clearKeyfile(newKeyfile, setNewKeyfile, newKeyfileRef, newKeyfileBytesRef);
      toast.success("Master password updated. Other open vault tabs have been locked.");
      await mutate();
    } catch (err: unknown) {
      const rawMessage = err instanceof Error ? err.message.trim() : "";
      const isDecryptError =
        !rawMessage ||
        (err instanceof Error && err.name === "OperationError") ||
        rawMessage.toLowerCase().includes("decrypt");
      const message = isDecryptError
        ? "Current master password or keyfile is incorrect."
        : rawMessage;
      setFieldError(message);
      toast.error(message);
    } finally {
      setIsSubmitting(false);
    }
  };

  const strengthVariant =
    strength.score === "strong"
      ? "default"
      : strength.score === "fair"
        ? "secondary"
        : "destructive";

  return (
    <Card>
      <form onSubmit={handleSubmit} className="flex flex-col gap-6">
        <CardHeader className="border-b border-border/60">
          <div className="flex items-center gap-2.5">
            <KeyRound className="size-4 text-primary" />
            <div>
              <CardTitle>Change Master Password</CardTitle>
              <CardDescription>
                Re-wrap your vault key locally without re-encrypting stored credentials.
              </CardDescription>
            </div>
          </div>
        </CardHeader>
        <CardContent className="space-y-5 pt-2">
          <InputField
            label="Current Master Password"
            type="password"
            autoComplete="current-password"
            iconStart={<Lock />}
            required
            value={currentPassword}
            onChange={(e) => {
              setCurrentPassword(e.target.value);
              if (fieldError) setFieldError(null);
            }}
            error={fieldError ?? undefined}
          />
          {meta.hasKeyfile && (
            <KeyfilePicker
              label="Current Keyfile"
              required
              hint={meta.keyfileFingerprint ? `Expected: ${meta.keyfileFingerprint}` : "Required"}
              inputRef={currentKeyfileRef}
              selection={currentKeyfile}
              onChange={(e) =>
                void handleKeyfileChange(
                  e,
                  setCurrentKeyfile,
                  currentKeyfileRef,
                  currentKeyfileBytesRef,
                )
              }
              onClear={() =>
                clearKeyfile(
                  currentKeyfile,
                  setCurrentKeyfile,
                  currentKeyfileRef,
                  currentKeyfileBytesRef,
                )
              }
            />
          )}
          <div className="space-y-2">
            <InputField
              label="New Master Password"
              type="password"
              autoComplete="new-password"
              iconStart={<KeyRound />}
              required
              placeholder={`Minimum ${MIN_MASTER_PASSWORD_LENGTH} characters`}
              value={newPassword}
              onChange={(e) => setNewPassword(e.target.value)}
            />
            {newPassword.length > 0 && (
              <div className="flex items-center justify-between gap-2 text-xs">
                <Badge variant={strengthVariant}>Strength: {strength.score}</Badge>
                {strength.reason && (
                  <span className="text-destructive text-right">{strength.reason}</span>
                )}
              </div>
            )}
          </div>
          <InputField
            label="Confirm New Master Password"
            type="password"
            autoComplete="new-password"
            required
            value={confirmPassword}
            onChange={(e) => setConfirmPassword(e.target.value)}
            error={
              confirmPassword.length > 0 && !passwordsMatch ? "Passwords do not match." : undefined
            }
          />
          <KeyfilePicker
            label="Optional New Keyfile"
            hint="Max 1 MB"
            inputRef={newKeyfileRef}
            selection={newKeyfile}
            onChange={(e) =>
              void handleKeyfileChange(e, setNewKeyfile, newKeyfileRef, newKeyfileBytesRef)
            }
            onClear={() =>
              clearKeyfile(newKeyfile, setNewKeyfile, newKeyfileRef, newKeyfileBytesRef)
            }
          />
        </CardContent>
        <CardFooter className="justify-end">
          <Button
            type="submit"
            loading={isSubmitting}
            disabled={!canSubmit}
            iconStart={<KeyRound />}
          >
            {isSubmitting ? "Updating..." : "Update Master Password"}
          </Button>
        </CardFooter>
      </form>
    </Card>
  );
}
