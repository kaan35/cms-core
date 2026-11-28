"use client";

import {
  Button,
  Card,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
  DialogDeleteConfirm,
  InputSearchField,
  PageHeader,
  SelectFilter,
  Skeleton,
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
} from "@cms/admin-shell";
import {
  AlertCircle,
  AlertTriangle,
  FileArchive,
  KeyRound,
  Lock,
  Plus,
  RefreshCw,
  Settings,
  WifiOff,
} from "lucide-react";
import Link from "next/link";
import * as React from "react";
import { VaultBackupDialog } from "./components/VaultBackupDialog";
import { VaultConflictDialog } from "./components/VaultConflictDialog";
import { VaultCredentialDialog } from "./components/VaultCredentialDialog";
import { VaultHealthPanel } from "./components/VaultHealthPanel";
import { VaultItemList } from "./components/VaultItemList";
import { VaultSetupWizard } from "./components/VaultSetupWizard";
import { VaultUnlockScreen } from "./components/VaultUnlockScreen";
import { useVault, type DecryptedVaultItem } from "./components/useVault";
import { useVaultShortcuts } from "./components/useVaultShortcuts";

export function VaultListPage() {
  const vault = useVault();
  const [search, setSearch] = React.useState("");
  const [selectedCategory, setSelectedCategory] = React.useState("all");
  const [activeTab, setActiveTab] = React.useState("active");
  const [selectedItemId, setSelectedItemId] = React.useState<string | null>(null);
  const [isItemDialogOpen, setIsItemDialogOpen] = React.useState(false);
  const [editingItem, setEditingItem] = React.useState<DecryptedVaultItem | null>(null);
  const [isBackupOpen, setIsBackupOpen] = React.useState(false);
  const [permanentDeleteCandidate, setPermanentDeleteCandidate] =
    React.useState<DecryptedVaultItem | null>(null);
  const [isPermanentlyDeleting, setIsPermanentlyDeleting] = React.useState(false);
  const searchWrapperRef = React.useRef<HTMLDivElement>(null);

  const activeItems = React.useMemo(
    () => vault.items.filter((i) => i.status === "active"),
    [vault.items],
  );
  const trashedItems = React.useMemo(
    () => vault.items.filter((i) => i.status === "trashed"),
    [vault.items],
  );
  const categories = React.useMemo(() => {
    const set = new Set<string>();
    for (const item of activeItems) {
      if (item.payload.category) set.add(item.payload.category);
    }
    return Array.from(set).sort();
  }, [activeItems]);

  const filterList = React.useCallback(
    (source: DecryptedVaultItem[]) => {
      const q = search.trim().toLowerCase();
      return source.filter((item) => {
        if (selectedCategory !== "all" && item.payload.category !== selectedCategory) return false;
        if (!q) return true;
        return (
          item.payload.title.toLowerCase().includes(q) ||
          item.payload.username.toLowerCase().includes(q) ||
          item.payload.url.toLowerCase().includes(q) ||
          item.payload.category.toLowerCase().includes(q) ||
          item.payload.tags.some((t) => t.toLowerCase().includes(q))
        );
      });
    },
    [search, selectedCategory],
  );

  const filteredActiveItems = React.useMemo(
    () => filterList(activeItems),
    [filterList, activeItems],
  );
  const filteredTrashedItems = React.useMemo(
    () => filterList(trashedItems),
    [filterList, trashedItems],
  );
  const visibleItems =
    activeTab === "active"
      ? filteredActiveItems
      : activeTab === "trash"
        ? filteredTrashedItems
        : [];

  useVaultShortcuts({
    enabled:
      vault.viewState === "unlocked" &&
      !isItemDialogOpen &&
      !isBackupOpen &&
      !vault.conflictState &&
      !permanentDeleteCandidate,
    shortcuts: vault.settings.shortcuts,
    visibleItems,
    selectedItemId,
    onSelectItem: setSelectedItemId,
    onLockVault: vault.lockVault,
    onCopySecret: vault.copySecret,
    searchWrapperRef,
  });

  if (vault.viewState === "loading") {
    return (
      <div className="space-y-4">
        <Skeleton className="h-12 w-64 rounded-xl" />
        <Skeleton className="h-64 w-full rounded-xl" />
      </div>
    );
  }

  if (vault.viewState === "error") {
    return (
      <Card className="mx-auto max-w-md">
        <CardHeader>
          <CardTitle className="flex items-center gap-2 text-destructive">
            <AlertCircle className="size-4" />
            Unable to Load Vault
          </CardTitle>
          <CardDescription>{vault.metaError}</CardDescription>
        </CardHeader>
        <CardFooter>
          <Button
            variant="outline"
            iconStart={<RefreshCw />}
            onClick={() => void vault.retryLoad()}
          >
            Retry
          </Button>
        </CardFooter>
      </Card>
    );
  }

  if (vault.viewState === "setup") {
    return (
      <div className="space-y-6 pb-16">
        <PageHeader
          title="Password Vault"
          description="Client-side zero-knowledge credential vault"
          icon={KeyRound}
        />
        <VaultSetupWizard onInitialized={(m, d) => void vault.handleInitialized(m, d)} />
      </div>
    );
  }

  if (vault.viewState === "locked" || !vault.meta || !vault.dek) {
    return (
      <div className="space-y-6 pb-16">
        <PageHeader
          title="Password Vault"
          description="End-to-end encrypted password manager"
          icon={KeyRound}
        />
        {vault.meta && (
          <VaultUnlockScreen meta={vault.meta} onUnlocked={(d) => void vault.handleUnlocked(d)} />
        )}
      </div>
    );
  }

  return (
    <div className="space-y-6 pb-16">
      <PageHeader
        title="Password Vault"
        description="End-to-end encrypted credentials unlocked in memory"
        icon={KeyRound}
        action={
          <div className="flex flex-wrap items-center gap-2">
            <Button
              size="sm"
              iconStart={<Plus className="size-3.5" />}
              onClick={() => {
                setEditingItem(null);
                setIsItemDialogOpen(true);
              }}
            >
              New Credential
            </Button>
            <Button
              size="sm"
              variant="outline"
              iconStart={<FileArchive className="size-3.5" />}
              onClick={() => setIsBackupOpen(true)}
            >
              Backup / KeePass
            </Button>
            <Link
              href="/dashboard/settings?tab=vault"
              className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-border bg-background px-3 text-xs font-medium text-foreground hover:bg-muted transition-colors"
            >
              <Settings className="size-3.5" />
              Settings
            </Link>
            <Button
              size="sm"
              variant="secondary"
              iconStart={<Lock className="size-3.5" />}
              title={`Lock Vault (${vault.settings.shortcuts.lock})`}
              onClick={vault.lockVault}
            >
              Lock Vault
            </Button>
          </div>
        }
      />

      {(vault.isOffline ||
        vault.clockSkewSeconds !== null ||
        vault.rollbackWarning ||
        vault.failedDecryptCount > 0) && (
        <div className="flex flex-wrap items-center gap-3 rounded-lg border border-destructive/30 bg-destructive/10 px-4 py-2.5 text-xs text-destructive">
          {vault.isOffline && (
            <span className="inline-flex items-center gap-1.5">
              <WifiOff className="size-4" />
              Offline mode: viewing cached encrypted items.
            </span>
          )}
          {vault.clockSkewSeconds !== null && (
            <span className="inline-flex items-center gap-1.5">
              <AlertTriangle className="size-4" />
              Device clock skew ({vault.clockSkewSeconds}s) may affect TOTP codes.
            </span>
          )}
          {vault.rollbackWarning && (
            <span className="inline-flex items-center gap-1.5">
              <AlertTriangle className="size-4" />
              Sync cursor rollback detected; verify server integrity.
            </span>
          )}
          {vault.failedDecryptCount > 0 && (
            <span className="inline-flex items-center gap-1.5">
              <AlertTriangle className="size-4" />
              {vault.failedDecryptCount} credential(s) could not be decrypted and were skipped.
            </span>
          )}
        </div>
      )}

      <div className="flex flex-wrap items-center gap-3">
        <div ref={searchWrapperRef} className="flex-1 max-w-sm">
          <InputSearchField
            value={search}
            onSearchChange={setSearch}
            placeholder="Instant search by title, username, URL, or tag..."
          />
        </div>
        <SelectFilter
          ariaLabel="Filter by category"
          value={selectedCategory}
          onValueChange={setSelectedCategory}
          options={[
            { value: "all", label: "All Categories" },
            ...categories.map((cat) => ({ value: cat, label: cat })),
          ]}
          className="w-44"
        />
        <Button
          size="sm"
          variant="outline"
          loading={vault.isSyncing}
          iconStart={<RefreshCw className="size-3.5" />}
          onClick={() => void vault.syncNow(undefined, undefined, true)}
        >
          Sync
        </Button>
      </div>

      <Tabs value={activeTab} onValueChange={setActiveTab}>
        <TabsList>
          <TabsTrigger value="active">Active ({activeItems.length})</TabsTrigger>
          <TabsTrigger value="trash">Trash ({trashedItems.length})</TabsTrigger>
          <TabsTrigger value="health">Health</TabsTrigger>
        </TabsList>
        <TabsContent value="active">
          <VaultItemList
            items={filteredActiveItems}
            selectedId={selectedItemId}
            onSelect={setSelectedItemId}
            onCopySecret={(secret, label) => void vault.copySecret(secret, label)}
            onEdit={(item) => {
              setEditingItem(item);
              setIsItemDialogOpen(true);
            }}
            onTrash={(item) => void vault.trashItem(item)}
          />
        </TabsContent>
        <TabsContent value="trash">
          <VaultItemList
            items={filteredTrashedItems}
            isTrash
            selectedId={selectedItemId}
            onSelect={setSelectedItemId}
            onCopySecret={(secret, label) => void vault.copySecret(secret, label)}
            onRestore={(item) => void vault.restoreItem(item)}
            onPermanentDelete={(item) => setPermanentDeleteCandidate(item)}
          />
        </TabsContent>
        <TabsContent value="health">
          <VaultHealthPanel
            items={activeItems.map((item) => ({
              id: item.id,
              title: item.payload.title,
              password: item.payload.password,
              passwordChangedAt: item.payload.passwordChangedAt,
              createdAt: item.updatedAt,
            }))}
          />
        </TabsContent>
      </Tabs>

      <VaultCredentialDialog
        open={isItemDialogOpen}
        onOpenChange={setIsItemDialogOpen}
        item={editingItem}
        categories={categories}
        onSave={vault.saveItem}
      />
      <VaultBackupDialog
        open={isBackupOpen}
        onOpenChange={setIsBackupOpen}
        items={vault.items}
        onImportItems={vault.importItemsBatch}
      />
      <VaultConflictDialog
        open={Boolean(vault.conflictState)}
        conflict={vault.conflictState?.summary ?? null}
        isResolving={vault.isResolvingConflict}
        onResolve={vault.resolveConflict}
        onOpenChange={(open) => {
          if (!open) vault.clearConflict();
        }}
      />
      <DialogDeleteConfirm
        open={Boolean(permanentDeleteCandidate)}
        onClose={() => {
          if (!isPermanentlyDeleting) setPermanentDeleteCandidate(null);
        }}
        onConfirm={() => {
          if (!permanentDeleteCandidate) return;
          const target = permanentDeleteCandidate;
          setIsPermanentlyDeleting(true);
          void vault.permanentlyDeleteItem(target).finally(() => {
            setIsPermanentlyDeleting(false);
            setPermanentDeleteCandidate(null);
          });
        }}
        isDeleting={isPermanentlyDeleting}
        title="Permanently Delete Credential"
        itemTitle={permanentDeleteCandidate?.payload.title}
        confirmLabel="Delete Forever"
      />
    </div>
  );
}
