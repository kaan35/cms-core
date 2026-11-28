"use client";

import { Badge, Button, Card, CardContent, CardHeader, CardTitle } from "@cms/admin-shell";
import { AlertTriangle, CheckCircle2, Clock, Copy, ShieldAlert, ShieldCheck } from "lucide-react";
import * as React from "react";
import {
  analyzeVaultHealth,
  checkPasswordBreachKAnonymity,
  type PasswordHealthItem,
} from "../crypto/vaultHealth";

export interface VaultHealthPanelProps {
  items: PasswordHealthItem[];
  staleDays?: number | undefined;
}

interface BreachedEntry {
  id: string;
  title: string;
  count: number;
}

export function VaultHealthPanel({ items, staleDays = 365 }: VaultHealthPanelProps) {
  const report = React.useMemo(
    () => analyzeVaultHealth(items, Date.now(), staleDays),
    [items, staleDays],
  );

  const [isChecking, setIsChecking] = React.useState(false);
  const [checkedCount, setCheckedCount] = React.useState(0);
  const [breachedEntries, setBreachedEntries] = React.useState<BreachedEntry[] | null>(null);
  const [breachError, setBreachError] = React.useState<string | null>(null);

  const reusedCount = React.useMemo(
    () => report.reusedGroups.reduce((sum, group) => sum + group.count, 0),
    [report.reusedGroups],
  );

  const scoreVariant =
    report.score >= 80 ? "default" : report.score >= 50 ? "secondary" : "destructive";

  const handleCheckBreaches = async () => {
    setIsChecking(true);
    setCheckedCount(0);
    setBreachError(null);

    try {
      const found: BreachedEntry[] = [];
      for (let i = 0; i < items.length; i += 1) {
        const item = items[i];
        if (!item) {
          continue;
        }
        const result = await checkPasswordBreachKAnonymity(item.password);
        if (result.breached) {
          found.push({ id: item.id, title: item.title, count: result.count });
        }
        setCheckedCount(i + 1);
      }
      setBreachedEntries(found);
    } catch (error) {
      setBreachError(error instanceof Error ? error.message : "Failed to complete breach check");
    } finally {
      setIsChecking(false);
    }
  };

  return (
    <Card>
      <CardHeader className="flex flex-row items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <ShieldCheck className="size-4 text-primary" />
          <CardTitle>Password Health</CardTitle>
        </div>
        <Badge variant={scoreVariant}>Score: {report.score}/100</Badge>
      </CardHeader>

      <CardContent className="flex flex-col gap-4">
        {report.total === 0 ? (
          <p className="text-xs text-muted-foreground">
            Add passwords to your vault to view client-side health metrics.
          </p>
        ) : (
          <>
            <div className="grid grid-cols-3 gap-3">
              <div className="flex flex-col gap-1 rounded-lg border border-border/60 p-3">
                <div className="flex items-center gap-1.5 text-xs text-muted-foreground">
                  <AlertTriangle className="size-3.5" />
                  <span>Weak</span>
                </div>
                <span className="text-lg font-semibold">{report.weakIds.length}</span>
              </div>

              <div className="flex flex-col gap-1 rounded-lg border border-border/60 p-3">
                <div className="flex items-center gap-1.5 text-xs text-muted-foreground">
                  <Copy className="size-3.5" />
                  <span>Reused</span>
                </div>
                <span className="text-lg font-semibold">{reusedCount}</span>
              </div>

              <div className="flex flex-col gap-1 rounded-lg border border-border/60 p-3">
                <div className="flex items-center gap-1.5 text-xs text-muted-foreground">
                  <Clock className="size-3.5" />
                  <span>Stale</span>
                </div>
                <span className="text-lg font-semibold">{report.staleIds.length}</span>
              </div>
            </div>

            <div className="flex flex-col gap-2">
              <div className="flex items-center justify-between gap-2">
                <Button
                  variant="outline"
                  size="sm"
                  loading={isChecking}
                  onClick={handleCheckBreaches}
                  iconStart={<ShieldAlert className="size-3.5" />}
                >
                  Check Breaches (k-Anonymity)
                </Button>
                {isChecking && (
                  <span className="text-xs text-muted-foreground">
                    Checking {checkedCount} of {items.length}...
                  </span>
                )}
              </div>

              {breachError && (
                <p className="text-xs text-destructive" role="alert">
                  {breachError}
                </p>
              )}

              {!isChecking &&
                breachedEntries !== null &&
                !breachError &&
                (breachedEntries.length === 0 ? (
                  <div className="flex items-center gap-1.5 text-xs text-muted-foreground">
                    <CheckCircle2 className="size-3.5 text-primary" />
                    <span>No breached passwords detected across {items.length} items.</span>
                  </div>
                ) : (
                  <div className="flex flex-col gap-1.5 rounded-lg border border-destructive/30 bg-destructive/5 p-3">
                    <div className="flex items-center justify-between">
                      <span className="text-xs font-medium text-destructive">
                        Breached passwords found
                      </span>
                      <Badge variant="destructive">{breachedEntries.length}</Badge>
                    </div>
                    <ul className="flex flex-col gap-1 text-xs">
                      {breachedEntries.map((entry) => (
                        <li key={entry.id} className="flex items-center justify-between gap-2">
                          <span className="truncate">{entry.title}</span>
                          <span className="shrink-0 text-muted-foreground">
                            {entry.count.toLocaleString()} exposures
                          </span>
                        </li>
                      ))}
                    </ul>
                  </div>
                ))}
            </div>
          </>
        )}
      </CardContent>
    </Card>
  );
}
