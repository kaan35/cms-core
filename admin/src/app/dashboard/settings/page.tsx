"use client";

import { ProtectedRoute, Skeleton } from "@cms/admin-shell";
import { SystemSettingsPage, type PluginSettingsTab } from "@cms/plugin-system-admin";
import { VaultSettingsTab } from "@cms/plugin-vault-admin";
import { KeyRound } from "lucide-react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { Suspense, useCallback, useMemo } from "react";

function SettingsPageContent() {
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const initialTab = searchParams.get("tab") ?? undefined;

  const handleTabChange = useCallback(
    (tabId: string) => {
      const params = new URLSearchParams(searchParams.toString());
      if (tabId === "general") {
        params.delete("tab");
      } else {
        params.set("tab", tabId);
      }
      const query = params.toString();
      router.replace(query ? `${pathname}?${query}` : pathname, { scroll: false });
    },
    [pathname, router, searchParams],
  );

  const pluginTabs = useMemo<PluginSettingsTab[]>(
    () => [
      {
        id: "vault",
        label: "Vault",
        pluginName: "plugin-vault",
        icon: <KeyRound className="size-3.5" />,
        content: <VaultSettingsTab />,
      },
    ],
    [],
  );

  return (
    <SystemSettingsPage
      pluginTabs={pluginTabs}
      initialTab={initialTab}
      onTabChange={handleTabChange}
    />
  );
}

export default function SettingsPage() {
  return (
    <ProtectedRoute requiredPermission={["system:settings:read", "system:settings:write"]}>
      <Suspense
        fallback={
          <div className="space-y-6">
            <Skeleton className="h-10 w-48" />
            <Skeleton className="h-48 w-full rounded-2xl" />
          </div>
        }
      >
        <SettingsPageContent />
      </Suspense>
    </ProtectedRoute>
  );
}
