"use client";

import {
  Badge,
  Button,
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  FormField,
  InputField,
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
  toast,
  triggerBlobDownload,
} from "@cms/admin-shell";
import { AlertTriangle, Download, FileArchive, LockOpen, Upload, X } from "lucide-react";
import * as React from "react";
import {
  MAX_BACKUP_IMPORT_BYTES,
  exportEncryptedCmsVaultBackup,
  exportKeePassXml2,
  importEncryptedCmsVaultBackup,
  importKeePassXml2,
  previewImportDuplicates,
  type ImportDuplicatePreview,
  type VaultBackupItem,
} from "../crypto/vaultBackup";
import type { DecryptedVaultItem } from "./useVault";

export interface VaultBackupDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  items: DecryptedVaultItem[];
  onImportItems: (items: VaultBackupItem[]) => Promise<number>;
}

const MIN_PASSPHRASE = 12;

function toBackupItems(items: DecryptedVaultItem[]): VaultBackupItem[] {
  return items
    .filter((i) => i.status === "active")
    .map((i) => ({
      id: i.id,
      title: i.payload.title,
      username: i.payload.username,
      password: i.payload.password,
      url: i.payload.url,
      category: i.payload.category,
      notes: i.payload.notes,
      tags: i.payload.tags,
      ...(i.payload.totpSecret ? { totpSecret: i.payload.totpSecret } : {}),
      ...(i.payload.passwordChangedAt ? { passwordChangedAt: i.payload.passwordChangedAt } : {}),
      ...(i.payload.passwordHistory?.length ? { passwordHistory: i.payload.passwordHistory } : {}),
    }));
}

export function VaultBackupDialog({
  open,
  onOpenChange,
  items,
  onImportItems,
}: VaultBackupDialogProps) {
  const [exportPassphrase, setExportPassphrase] = React.useState("");
  const [isExporting, setIsExporting] = React.useState(false);
  const [rawImportText, setRawImportText] = React.useState<string | null>(null);
  const [importKind, setImportKind] = React.useState<"encrypted" | "keepass" | null>(null);
  const [importPassphrase, setImportPassphrase] = React.useState("");
  const [preview, setPreview] = React.useState<ImportDuplicatePreview | null>(null);
  const [warnings, setWarnings] = React.useState<string[]>([]);
  const [importError, setImportError] = React.useState<string | null>(null);
  const [isParsing, setIsParsing] = React.useState(false);
  const [isImporting, setIsImporting] = React.useState(false);
  const existing = React.useMemo(() => toBackupItems(items), [items]);

  React.useEffect(() => {
    if (!open) return;
    setExportPassphrase("");
    setRawImportText(null);
    setImportKind(null);
    setImportPassphrase("");
    setPreview(null);
    setWarnings([]);
    setImportError(null);
  }, [open]);

  const handleEncryptedExport = async () => {
    if (exportPassphrase.length < MIN_PASSPHRASE) {
      toast.error(`Passphrase must be at least ${MIN_PASSPHRASE} characters.`);
      return;
    }
    setIsExporting(true);
    try {
      const json = await exportEncryptedCmsVaultBackup(existing, exportPassphrase);
      const stamp = new Date().toISOString().slice(0, 10);
      triggerBlobDownload(
        new Blob([json], { type: "application/json" }),
        `cms-vault-${stamp}.cmsvault.json`,
      );
      setExportPassphrase("");
      toast.success("Encrypted vault backup downloaded.");
    } catch (err: unknown) {
      toast.error(err instanceof Error ? err.message : "Failed to export encrypted backup.");
    } finally {
      setIsExporting(false);
    }
  };

  const handleKeePassExport = () => {
    const stamp = new Date().toISOString().slice(0, 10);
    triggerBlobDownload(
      new Blob([exportKeePassXml2(existing)], { type: "application/xml" }),
      `cms-vault-${stamp}.xml`,
    );
    toast.success("KeePass XML 2.x file downloaded.");
  };

  const handleFileChange = async (event: React.ChangeEvent<HTMLInputElement>) => {
    setImportError(null);
    setPreview(null);
    setWarnings([]);
    const file = event.target.files?.[0];
    if (!file) return;
    if (file.size > MAX_BACKUP_IMPORT_BYTES) {
      setRawImportText(null);
      setImportKind(null);
      setImportError(
        `Backup file exceeds maximum allowed size of ${MAX_BACKUP_IMPORT_BYTES} bytes.`,
      );
      return;
    }
    try {
      const text = await file.text();
      setRawImportText(text);
      if (file.name.toLowerCase().endsWith(".xml")) {
        setImportKind("keepass");
        const parsed = importKeePassXml2(text);
        setWarnings(parsed.warnings);
        setPreview(previewImportDuplicates(parsed.items, existing));
      } else {
        setImportKind("encrypted");
      }
    } catch (err: unknown) {
      setImportError(err instanceof Error ? err.message : "Failed to read backup file.");
    }
  };

  const handleDecryptPreview = async () => {
    if (!rawImportText) return;
    setIsParsing(true);
    setImportError(null);
    try {
      const parsed = await importEncryptedCmsVaultBackup(rawImportText, importPassphrase);
      setPreview(previewImportDuplicates(parsed, existing));
    } catch (err: unknown) {
      const rawMessage = err instanceof Error ? err.message.trim() : "";
      const isDecryptError =
        !rawMessage ||
        (err instanceof Error && err.name === "OperationError") ||
        rawMessage.toLowerCase().includes("decrypt");
      const message = isDecryptError
        ? "Invalid backup passphrase or corrupted backup file."
        : rawMessage;
      setImportError(message);
      toast.error(message);
    } finally {
      setIsParsing(false);
    }
  };

  const handleConfirmImport = async () => {
    if (!preview || preview.newItems.length === 0) return;
    setIsImporting(true);
    try {
      const count = await onImportItems(preview.newItems);
      toast.success(`Imported ${count} credential(s).`);
      onOpenChange(false);
    } catch (err: unknown) {
      toast.error(err instanceof Error ? err.message : "Failed to import credentials.");
    } finally {
      setIsImporting(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-xl">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <FileArchive className="size-4 text-primary" />
            Vault Backup &amp; KeePass
          </DialogTitle>
          <DialogDescription>
            Export or import credentials using encrypted CMS backups or KeePass XML 2.x.
          </DialogDescription>
        </DialogHeader>
        <DialogBody>
          <Tabs defaultValue="export">
            <TabsList>
              <TabsTrigger value="export">Export</TabsTrigger>
              <TabsTrigger value="import">Import</TabsTrigger>
            </TabsList>

            <TabsContent value="export" className="space-y-4 pt-2">
              <div className="rounded-lg border border-border p-4 space-y-3">
                <p className="text-xs font-medium text-foreground">
                  Encrypted CMS Backup (.cmsvault.json)
                </p>
                <InputField
                  label="Backup Passphrase"
                  type="password"
                  autoComplete="new-password"
                  placeholder={`Minimum ${MIN_PASSPHRASE} characters`}
                  value={exportPassphrase}
                  onChange={(e) => setExportPassphrase(e.target.value)}
                />
                <Button
                  size="sm"
                  loading={isExporting}
                  disabled={existing.length === 0 || exportPassphrase.length < MIN_PASSPHRASE}
                  iconStart={<Download className="size-3.5" />}
                  onClick={handleEncryptedExport}
                >
                  Download Encrypted Backup ({existing.length})
                </Button>
              </div>
              <div className="rounded-lg border border-destructive/30 bg-destructive/5 p-4 space-y-3">
                <div className="flex items-center gap-2 text-xs font-medium text-destructive">
                  <AlertTriangle className="size-4 shrink-0" />
                  KeePass XML 2.x Export (Unencrypted Plaintext)
                </div>
                <p className="text-xs text-muted-foreground">
                  KeePass XML stores passwords in plaintext. Encrypt or delete it right after
                  import.
                </p>
                <Button
                  size="sm"
                  variant="outline"
                  disabled={existing.length === 0}
                  iconStart={<Download className="size-3.5" />}
                  onClick={handleKeePassExport}
                >
                  Export KeePass XML
                </Button>
              </div>
            </TabsContent>

            <TabsContent value="import" className="space-y-4 pt-2">
              <FormField label="Select Backup File (.cmsvault.json, .json, or .xml)">
                <input
                  type="file"
                  accept=".cmsvault.json,.json,.xml"
                  onChange={handleFileChange}
                  className="block w-full text-xs text-muted-foreground file:mr-3 file:rounded-lg file:border file:border-border file:bg-muted file:px-3 file:py-1.5 file:text-xs file:font-medium file:text-foreground hover:file:bg-muted/80"
                />
              </FormField>
              {importKind === "encrypted" && !preview && (
                <div className="flex items-end gap-2">
                  <div className="flex-1">
                    <InputField
                      label="Backup Passphrase"
                      type="password"
                      value={importPassphrase}
                      onChange={(e) => setImportPassphrase(e.target.value)}
                    />
                  </div>
                  <Button
                    size="sm"
                    loading={isParsing}
                    disabled={!importPassphrase}
                    iconStart={<LockOpen className="size-3.5" />}
                    onClick={handleDecryptPreview}
                  >
                    Decrypt &amp; Preview
                  </Button>
                </div>
              )}
              {importError && (
                <p className="rounded-lg border border-destructive/30 bg-destructive/10 p-3 text-xs text-destructive">
                  {importError}
                </p>
              )}
              {preview && (
                <div className="rounded-lg border border-border bg-muted/40 p-3 space-y-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <Badge variant="default">New: {preview.newItems.length}</Badge>
                    <Badge variant="secondary">Duplicates: {preview.duplicates.length}</Badge>
                    <Badge variant="outline">Conflicts: {preview.conflicts.length}</Badge>
                  </div>
                  {warnings.length > 0 && (
                    <ul className="list-disc pl-4 text-xs text-muted-foreground space-y-0.5">
                      {warnings.map((w, idx) => (
                        <li key={idx}>{w}</li>
                      ))}
                    </ul>
                  )}
                  <Button
                    size="sm"
                    loading={isImporting}
                    disabled={preview.newItems.length === 0}
                    iconStart={<Upload className="size-3.5" />}
                    onClick={handleConfirmImport}
                  >
                    Import {preview.newItems.length} New Item(s)
                  </Button>
                </div>
              )}
            </TabsContent>
          </Tabs>
        </DialogBody>
        <DialogFooter>
          <Button
            variant="outline"
            iconStart={<X className="size-3.5" />}
            onClick={() => onOpenChange(false)}
          >
            Close
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
