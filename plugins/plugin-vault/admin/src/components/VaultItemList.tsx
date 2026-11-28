"use client";

import {
  Badge,
  Button,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TablePagination,
  TableRow,
  Tooltip,
  formatDate,
  getSafeHttpUrl,
  isPastThreshold,
  toast,
} from "@cms/admin-shell";
import {
  Copy,
  ExternalLink,
  Eye,
  EyeOff,
  KeyRound,
  Pencil,
  RotateCcw,
  ShieldAlert,
  Trash2,
} from "lucide-react";
import * as React from "react";
import { generateTotpCode, type TotpCodeResult } from "../crypto/vaultTotp";
import type { DecryptedVaultItem } from "./useVault";

function TotpCell({ secret, onCopy }: { secret: string; onCopy: (code: string) => void }) {
  const [isRevealed, setIsRevealed] = React.useState(false);
  const [totp, setTotp] = React.useState<TotpCodeResult | null>(null);

  React.useEffect(() => {
    if (!isRevealed) {
      setTotp(null);
      return;
    }
    let active = true;
    const refresh = async () => {
      try {
        const next = await generateTotpCode(secret);
        if (active) setTotp(next);
      } catch {
        if (active) setTotp(null);
      }
    };
    void refresh();
    const timer = setInterval(() => void refresh(), 1000);
    return () => {
      active = false;
      clearInterval(timer);
    };
  }, [isRevealed, secret]);

  const handleCopy = async (e: React.MouseEvent) => {
    e.stopPropagation();
    try {
      const current = totp ?? (await generateTotpCode(secret));
      onCopy(current.code);
    } catch {
      toast.error("Invalid TOTP secret.");
    }
  };

  return (
    <div className="flex items-center gap-1.5">
      {isRevealed && totp ? (
        <span className="inline-flex items-center gap-1.5 rounded-md border border-primary/30 bg-primary/10 px-2 py-0.5 font-mono text-xs text-primary">
          <span>{totp.code}</span>
          <span className="text-muted-foreground">{totp.remainingSeconds}s</span>
        </span>
      ) : (
        <span className="font-mono text-xs text-muted-foreground">••••••</span>
      )}
      <Tooltip content={isRevealed ? "Hide TOTP code" : "Reveal TOTP code"}>
        <Button
          variant="ghost"
          size="icon-xs"
          aria-label={isRevealed ? "Hide TOTP code" : "Reveal TOTP code"}
          onClick={(e) => {
            e.stopPropagation();
            setIsRevealed((prev) => !prev);
          }}
        >
          {isRevealed ? (
            <EyeOff className="size-3.5 text-muted-foreground" />
          ) : (
            <Eye className="size-3.5 text-muted-foreground" />
          )}
        </Button>
      </Tooltip>
      <Tooltip content="Copy TOTP code">
        <Button
          variant="ghost"
          size="icon-xs"
          aria-label="Copy TOTP code"
          onClick={(e) => void handleCopy(e)}
        >
          <Copy className="size-3.5 text-muted-foreground" />
        </Button>
      </Tooltip>
    </div>
  );
}

export interface VaultItemListProps {
  items: DecryptedVaultItem[];
  isTrash?: boolean;
  selectedId?: string | null;
  onSelect?: (id: string) => void;
  onCopySecret: (secret: string, label: string) => void;
  onEdit?: (item: DecryptedVaultItem) => void;
  onTrash?: (item: DecryptedVaultItem) => void;
  onRestore?: (item: DecryptedVaultItem) => void;
  onPermanentDelete?: (item: DecryptedVaultItem) => void;
}

export function VaultItemList({
  items,
  isTrash = false,
  selectedId,
  onSelect,
  onCopySecret,
  onEdit,
  onTrash,
  onRestore,
  onPermanentDelete,
}: VaultItemListProps) {
  const [revealedIds, setRevealedIds] = React.useState<Record<string, boolean>>({});
  const [page, setPage] = React.useState(1);
  const [limit, setLimit] = React.useState(25);

  const totalCount = items.length;
  const totalPages = Math.max(1, Math.ceil(totalCount / limit));
  const safePage = Math.min(page, totalPages);

  React.useEffect(() => {
    setPage(1);
  }, [isTrash]);

  React.useEffect(() => {
    if (page > totalPages) {
      setPage(totalPages);
    }
  }, [page, totalPages]);

  const prevSelectedIdRef = React.useRef<string | null | undefined>(selectedId);

  React.useEffect(() => {
    if (prevSelectedIdRef.current === selectedId) return;
    prevSelectedIdRef.current = selectedId;
    if (!selectedId) return;
    const selectedIndex = items.findIndex((i) => i.id === selectedId);
    if (selectedIndex === -1) return;
    const targetPage = Math.floor(selectedIndex / limit) + 1;
    setPage(targetPage);
  }, [selectedId, items, limit]);

  const paginatedItems = React.useMemo(
    () => items.slice((safePage - 1) * limit, safePage * limit),
    [items, safePage, limit],
  );

  return (
    <div className="rounded-2xl border border-border/80 bg-card overflow-hidden shadow-2xs">
      {items.length === 0 ? (
        <div className="flex flex-col items-center justify-center p-12 py-16 text-center">
          <div className="flex size-12 items-center justify-center rounded-2xl bg-muted/70 border border-border/80 text-muted-foreground mb-3.5 shadow-2xs">
            <KeyRound className="size-6 opacity-80" />
          </div>
          <h3 className="text-sm font-semibold text-foreground">
            {isTrash ? "Trash is empty" : "No credentials found"}
          </h3>
          <p className="text-xs text-muted-foreground mt-1.5 max-w-sm mx-auto leading-relaxed">
            {isTrash
              ? "Deleted credentials will appear here until permanently removed."
              : "No credentials match your current search or filter criteria."}
          </p>
        </div>
      ) : (
        <Table>
          <TableHeader>
            <TableRow className="bg-muted/40 hover:bg-muted/40 text-xs">
              <TableHead className="font-semibold">Account / Title</TableHead>
              <TableHead className="font-semibold">Username / Email</TableHead>
              <TableHead className="font-semibold">Password</TableHead>
              <TableHead className="font-semibold">2FA / TOTP</TableHead>
              <TableHead className="font-semibold">URL</TableHead>
              <TableHead className="text-right font-semibold">Actions</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {paginatedItems.map((item) => {
              const isRevealed = Boolean(revealedIds[item.id]);
              const isSelected = selectedId === item.id;
              const pwdDate = item.payload.passwordChangedAt || item.updatedAt;
              const isStale = Boolean(pwdDate) && isPastThreshold(pwdDate, 365, "days");
              const safeUrl = item.payload.url ? getSafeHttpUrl(item.payload.url) : null;

              return (
                <TableRow
                  key={item.id}
                  onClick={() => onSelect?.(item.id)}
                  data-selected={isSelected ? "true" : undefined}
                  className={`text-xs transition-colors ${onSelect ? "cursor-pointer" : ""} ${
                    isSelected ? "bg-primary/10 hover:bg-primary/15" : "hover:bg-muted/30"
                  }`}
                >
                  <TableCell className="font-medium">
                    <div className="flex items-center gap-2.5">
                      <div className="flex size-9 items-center justify-center rounded-xl bg-primary/10 text-primary border border-primary/20 shrink-0">
                        <KeyRound className="size-4" />
                      </div>
                      <div className="min-w-0">
                        <div className="flex items-center gap-2">
                          <span className="font-semibold text-foreground truncate">
                            {item.payload.title}
                          </span>
                          {item.payload.category && (
                            <Badge variant="secondary">{item.payload.category}</Badge>
                          )}
                        </div>
                        {item.payload.notes && (
                          <p className="text-xs text-muted-foreground/80 line-clamp-1 mt-0.5">
                            {item.payload.notes}
                          </p>
                        )}
                      </div>
                    </div>
                  </TableCell>

                  <TableCell>
                    {item.payload.username ? (
                      <div className="flex items-center gap-1.5">
                        <span className="font-mono text-muted-foreground truncate max-w-44">
                          {item.payload.username}
                        </span>
                        <Tooltip content="Copy username">
                          <Button
                            variant="ghost"
                            size="icon-xs"
                            aria-label="Copy username"
                            onClick={(e) => {
                              e.stopPropagation();
                              onCopySecret(item.payload.username, "Username");
                            }}
                          >
                            <Copy className="size-3.5 text-muted-foreground" />
                          </Button>
                        </Tooltip>
                      </div>
                    ) : (
                      <span className="text-muted-foreground">—</span>
                    )}
                  </TableCell>

                  <TableCell>
                    <div className="flex items-center gap-1.5">
                      <span className="font-mono text-xs truncate max-w-40">
                        {isRevealed ? item.payload.password : "••••••••••••"}
                      </span>
                      <Tooltip content={isRevealed ? "Hide password" : "Reveal password"}>
                        <Button
                          variant="ghost"
                          size="icon-xs"
                          aria-label={isRevealed ? "Hide password" : "Reveal password"}
                          onClick={(e) => {
                            e.stopPropagation();
                            setRevealedIds((p) => ({ ...p, [item.id]: !p[item.id] }));
                          }}
                        >
                          {isRevealed ? (
                            <EyeOff className="size-3.5 text-muted-foreground" />
                          ) : (
                            <Eye className="size-3.5 text-muted-foreground" />
                          )}
                        </Button>
                      </Tooltip>
                      <Tooltip content="Copy password">
                        <Button
                          variant="ghost"
                          size="icon-xs"
                          aria-label="Copy password"
                          onClick={(e) => {
                            e.stopPropagation();
                            onCopySecret(item.payload.password, "Password");
                          }}
                        >
                          <Copy className="size-3.5 text-muted-foreground" />
                        </Button>
                      </Tooltip>
                    </div>
                    {isStale && pwdDate && (
                      <div className="mt-1 flex items-center">
                        <Tooltip content={`Password last changed on ${formatDate(pwdDate)}`}>
                          <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-xs font-medium bg-amber-500/10 text-amber-500 border border-amber-500/20 cursor-default">
                            <ShieldAlert className="size-3 shrink-0" />
                            Changed &gt; 1 year ago
                          </span>
                        </Tooltip>
                      </div>
                    )}
                  </TableCell>

                  <TableCell>
                    {item.payload.totpSecret ? (
                      <TotpCell
                        secret={item.payload.totpSecret}
                        onCopy={(code) => onCopySecret(code, "TOTP code")}
                      />
                    ) : (
                      <span className="text-muted-foreground">—</span>
                    )}
                  </TableCell>

                  <TableCell>
                    {item.payload.url ? (
                      safeUrl ? (
                        <a
                          href={safeUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          onClick={(e) => e.stopPropagation()}
                          className="inline-flex items-center gap-1 text-primary hover:underline font-mono text-xs"
                        >
                          {item.payload.url.replace(/^https?:\/\//, "").slice(0, 24)}
                          <ExternalLink className="size-3 shrink-0" />
                        </a>
                      ) : (
                        <span className="font-mono text-xs text-muted-foreground truncate max-w-44">
                          {item.payload.url}
                        </span>
                      )
                    ) : (
                      <span className="text-muted-foreground">—</span>
                    )}
                  </TableCell>

                  <TableCell className="text-right">
                    <div className="flex items-center justify-end gap-1">
                      {!isTrash ? (
                        <>
                          <Tooltip content="Edit Credential">
                            <Button
                              variant="ghost"
                              size="icon-xs"
                              aria-label="Edit credential"
                              onClick={(e) => {
                                e.stopPropagation();
                                onEdit?.(item);
                              }}
                            >
                              <Pencil className="size-3.5 text-muted-foreground hover:text-foreground" />
                            </Button>
                          </Tooltip>
                          <Tooltip content="Move to Trash">
                            <Button
                              variant="ghost"
                              size="icon-xs"
                              aria-label="Move to trash"
                              onClick={(e) => {
                                e.stopPropagation();
                                onTrash?.(item);
                              }}
                              className="hover:text-destructive"
                            >
                              <Trash2 className="size-3.5 text-muted-foreground" />
                            </Button>
                          </Tooltip>
                        </>
                      ) : (
                        <>
                          <Button
                            size="sm"
                            variant="outline"
                            iconStart={<RotateCcw className="size-3.5" />}
                            onClick={(e) => {
                              e.stopPropagation();
                              onRestore?.(item);
                            }}
                          >
                            Restore
                          </Button>
                          <Button
                            size="sm"
                            variant="destructive"
                            iconStart={<Trash2 className="size-3.5" />}
                            onClick={(e) => {
                              e.stopPropagation();
                              onPermanentDelete?.(item);
                            }}
                          >
                            Delete Forever
                          </Button>
                        </>
                      )}
                    </div>
                  </TableCell>
                </TableRow>
              );
            })}
          </TableBody>
        </Table>
      )}
      {totalCount > 0 && (
        <TablePagination
          page={safePage}
          totalPages={totalPages}
          totalCount={totalCount}
          limit={limit}
          onPageChange={setPage}
          onLimitChange={(nextLimit) => {
            setLimit(nextLimit);
            setPage(1);
          }}
        />
      )}
    </div>
  );
}
