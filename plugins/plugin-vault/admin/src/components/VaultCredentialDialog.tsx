"use client";

import {
  Button,
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  FormField,
  Input,
  InputField,
  Textarea,
  generateSecurePassword,
  toast,
  useSaveShortcut,
} from "@cms/admin-shell";
import {
  Eye,
  EyeOff,
  FileText,
  Folder,
  Globe,
  History,
  KeyRound,
  Lock,
  Plus,
  Save,
  ShieldCheck,
  Sparkles,
  Tag,
  User,
  X,
} from "lucide-react";
import * as React from "react";
import type { DecryptedVaultItemPayload } from "../crypto/vaultRuntime";
import type { DecryptedVaultItem } from "./useVault";

export interface VaultCredentialDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  item: DecryptedVaultItem | null;
  categories: string[];
  onSave: (payload: DecryptedVaultItemPayload, existing?: DecryptedVaultItem) => Promise<boolean>;
}

export function VaultCredentialDialog({
  open,
  onOpenChange,
  item,
  categories,
  onSave,
}: VaultCredentialDialogProps) {
  const [title, setTitle] = React.useState("");
  const [username, setUsername] = React.useState("");
  const [password, setPassword] = React.useState("");
  const [url, setUrl] = React.useState("");
  const [category, setCategory] = React.useState("General");
  const [totpSecret, setTotpSecret] = React.useState("");
  const [tagsText, setTagsText] = React.useState("");
  const [notes, setNotes] = React.useState("");
  const [showPassword, setShowPassword] = React.useState(false);
  const [revealedHistoryIndices, setRevealedHistoryIndices] = React.useState<
    Record<number, boolean>
  >({});
  const [isSaving, setIsSaving] = React.useState(false);

  React.useEffect(() => {
    if (!open) return;
    setTitle(item?.payload.title ?? "");
    setUsername(item?.payload.username ?? "");
    setPassword(item?.payload.password ?? "");
    setUrl(item?.payload.url ?? "");
    setCategory(item?.payload.category || "General");
    setTotpSecret(item?.payload.totpSecret ?? "");
    setTagsText(item?.payload.tags.join(", ") ?? "");
    setNotes(item?.payload.notes ?? "");
    setShowPassword(false);
    setRevealedHistoryIndices({});
  }, [open, item]);

  const handleSubmit = async (event?: React.FormEvent<HTMLFormElement>) => {
    event?.preventDefault();
    if (!title.trim()) {
      toast.error("Title is required.");
      return;
    }
    if (!password) {
      toast.error("Password is required.");
      return;
    }
    setIsSaving(true);
    try {
      const tags = tagsText
        .split(",")
        .map((t) => t.trim())
        .filter(Boolean);
      const trimmedTotp = totpSecret.trim();
      const payload: DecryptedVaultItemPayload = {
        title: title.trim(),
        username: username.trim(),
        password,
        url: url.trim(),
        category: category.trim() || "General",
        notes,
        tags,
        ...(trimmedTotp ? { totpSecret: trimmedTotp } : {}),
      };
      if (await onSave(payload, item ?? undefined)) onOpenChange(false);
    } catch (err: unknown) {
      toast.error(err instanceof Error ? err.message : "Failed to save credential.");
    } finally {
      setIsSaving(false);
    }
  };

  useSaveShortcut(() => {
    if (open && !isSaving) void handleSubmit();
  }, open);

  const history = item?.payload.passwordHistory ?? [];

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-xl">
        <form onSubmit={handleSubmit} className="flex flex-col flex-1 min-h-0">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <KeyRound className="size-4 text-primary" />
              {item ? "Edit Credential" : "New Credential"}
            </DialogTitle>
            <DialogDescription>
              Encrypted locally in your browser before syncing to the server.
            </DialogDescription>
          </DialogHeader>

          <DialogBody className="space-y-4">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <InputField
                label="Title"
                required
                autoFocus
                iconStart={<FileText className="size-3.5" />}
                placeholder="e.g. GitHub"
                value={title}
                onChange={(e) => setTitle(e.target.value)}
              />
              <InputField
                label="Category"
                list="vault-categories"
                iconStart={<Folder className="size-3.5" />}
                placeholder="General"
                value={category}
                onChange={(e) => setCategory(e.target.value)}
              />
              <datalist id="vault-categories">
                {categories.map((cat) => (
                  <option key={cat} value={cat} />
                ))}
              </datalist>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <InputField
                label="Username / Email"
                autoComplete="off"
                iconStart={<User className="size-3.5" />}
                placeholder="admin@example.com"
                value={username}
                onChange={(e) => setUsername(e.target.value)}
              />
              <InputField
                label="URL"
                iconStart={<Globe className="size-3.5" />}
                placeholder="https://example.com"
                value={url}
                onChange={(e) => setUrl(e.target.value)}
              />
            </div>

            <FormField label="Password" required>
              <div className="flex items-center gap-2">
                <Input
                  type={showPassword ? "text" : "password"}
                  autoComplete="new-password"
                  required
                  iconStart={<Lock className="size-3.5" />}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  className="font-mono"
                />
                <Button
                  type="button"
                  variant="outline"
                  size="icon-sm"
                  onClick={() => setShowPassword((p) => !p)}
                  aria-label={showPassword ? "Hide password" : "Show password"}
                >
                  {showPassword ? <EyeOff className="size-4" /> : <Eye className="size-4" />}
                </Button>
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  iconStart={<Sparkles className="size-3.5" />}
                  onClick={() => {
                    setPassword(generateSecurePassword());
                    setShowPassword(true);
                  }}
                >
                  Generate
                </Button>
              </div>
            </FormField>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <InputField
                label="TOTP Secret (Optional)"
                iconStart={<ShieldCheck className="size-3.5" />}
                placeholder="Base32 or otpauth:// URI"
                autoComplete="off"
                value={totpSecret}
                onChange={(e) => setTotpSecret(e.target.value)}
              />
              <InputField
                label="Tags (Comma-separated)"
                iconStart={<Tag className="size-3.5" />}
                placeholder="prod, cloud, ssh"
                value={tagsText}
                onChange={(e) => setTagsText(e.target.value)}
              />
            </div>

            <FormField label="Notes">
              <Textarea
                rows={3}
                placeholder="Recovery instructions or notes..."
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
              />
            </FormField>

            {history.length > 0 && (
              <div className="rounded-lg border border-border bg-muted/40 p-3 space-y-2">
                <div className="flex items-center gap-1.5 text-xs font-medium text-foreground">
                  <History className="size-3.5 text-muted-foreground" />
                  Password History ({history.length})
                </div>
                <ul className="space-y-1 text-xs">
                  {history.map((entry, idx) => {
                    const isHistoryRevealed = Boolean(revealedHistoryIndices[idx]);
                    return (
                      <li
                        key={`${entry.changedAt}-${idx}`}
                        className="flex items-center justify-between gap-2 text-muted-foreground"
                      >
                        <div className="flex items-center gap-1.5 min-w-0">
                          <code className="font-mono truncate text-foreground">
                            {isHistoryRevealed ? entry.password : "••••••••••••"}
                          </code>
                          <Button
                            type="button"
                            variant="ghost"
                            size="icon-xs"
                            aria-label={
                              isHistoryRevealed
                                ? "Hide historical password"
                                : "Reveal historical password"
                            }
                            onClick={() =>
                              setRevealedHistoryIndices((prev) => ({
                                ...prev,
                                [idx]: !prev[idx],
                              }))
                            }
                          >
                            {isHistoryRevealed ? (
                              <EyeOff className="size-3.5 text-muted-foreground" />
                            ) : (
                              <Eye className="size-3.5 text-muted-foreground" />
                            )}
                          </Button>
                        </div>
                        <span className="shrink-0">{entry.changedAt.slice(0, 10)}</span>
                      </li>
                    );
                  })}
                </ul>
              </div>
            )}
          </DialogBody>

          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              disabled={isSaving}
              iconStart={<X className="size-3.5" />}
              onClick={() => onOpenChange(false)}
            >
              Cancel
            </Button>
            <Button
              type="submit"
              loading={isSaving}
              iconStart={item ? <Save className="size-4" /> : <Plus className="size-4" />}
            >
              {item ? "Save Changes" : "Create Credential"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
