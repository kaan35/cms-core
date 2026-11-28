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
} from "@cms/admin-shell";
import { AlertTriangle, Check, Copy, Server } from "lucide-react";

export type VaultConflictResolution = "keep_mine" | "use_server" | "keep_both";

export interface VaultConflictSummary {
  itemId: string;
  localTitle: string;
  serverTitle: string;
  localRevision: number;
  serverRevision: number;
  serverUpdatedAt: string;
}

export interface VaultConflictDialogProps {
  open: boolean;
  conflict: VaultConflictSummary | null;
  isResolving?: boolean | undefined;
  onResolve: (resolution: VaultConflictResolution) => void | Promise<void>;
  onOpenChange: (open: boolean) => void;
}

export function VaultConflictDialog({
  open,
  conflict,
  isResolving = false,
  onResolve,
  onOpenChange,
}: VaultConflictDialogProps) {
  if (!conflict) {
    return null;
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-xl">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <AlertTriangle className="size-4 text-destructive shrink-0" />
            Sync Conflict Detected
          </DialogTitle>
          <DialogDescription>
            This vault entry was updated on another device while you were editing it. Choose how to
            resolve the conflict.
          </DialogDescription>
        </DialogHeader>
        <DialogBody>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div className="rounded-lg border border-border bg-muted/40 p-3 space-y-1.5">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-medium text-foreground">Your Version</span>
                <Badge variant="secondary">Rev {conflict.localRevision}</Badge>
              </div>
              <p className="text-xs text-muted-foreground truncate">{conflict.localTitle}</p>
            </div>
            <div className="rounded-lg border border-border bg-muted/40 p-3 space-y-1.5">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-medium text-foreground">Server Version</span>
                <Badge variant="outline">Rev {conflict.serverRevision}</Badge>
              </div>
              <p className="text-xs text-muted-foreground truncate">{conflict.serverTitle}</p>
              <p className="text-xs text-muted-foreground">Updated: {conflict.serverUpdatedAt}</p>
            </div>
          </div>
          <p className="text-xs text-muted-foreground">
            Choosing <span className="font-medium text-foreground">Keep Both</span> preserves the
            server entry and saves your changes as a separate copy so no data is lost.
          </p>
        </DialogBody>
        <DialogFooter>
          <Button
            variant="outline"
            disabled={isResolving}
            iconStart={<Server className="size-3.5" />}
            onClick={() => void onResolve("use_server")}
          >
            Use Server Version
          </Button>
          <Button
            variant="secondary"
            disabled={isResolving}
            iconStart={<Copy className="size-3.5" />}
            onClick={() => void onResolve("keep_both")}
          >
            Keep Both (Create Copy)
          </Button>
          <Button
            variant="default"
            loading={isResolving}
            iconStart={<Check className="size-3.5" />}
            onClick={() => void onResolve("keep_mine")}
          >
            Keep Mine
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
