"use client";

import {
  api,
  Button,
  Skeleton,
  toast,
  useApi,
  useSaveShortcut,
  mutate as globalMutate,
} from "@cms/admin-shell";
import { Globe, Palette, Save } from "lucide-react";
import * as React from "react";
import { GeneralSettingsTab } from "./settings/GeneralSettingsTab";
import type {
  PluginSettingsTab,
  SettingsFormData,
  SystemSettingsData,
} from "./settings/settingsTypes";
import { ThemeSettingsTab } from "./settings/ThemeSettingsTab";

export type {
  PluginSettingsTab,
  SettingsFormData,
  SystemSettingsData,
} from "./settings/settingsTypes";

export interface SettingsEditorProps {
  pluginTabs?: PluginSettingsTab[] | undefined;
  initialTab?: string | undefined;
  onTabChange?: ((tabId: string) => void) | undefined;
}

export function SettingsEditor({
  pluginTabs = [],
  initialTab,
  onTabChange,
}: SettingsEditorProps = {}) {
  const { data: rawData, isLoading } = useApi<
    { settings: SystemSettingsData } | SystemSettingsData
  >("/settings");

  const settings: SystemSettingsData =
    rawData && "settings" in rawData
      ? (rawData.settings as SystemSettingsData)
      : (rawData as SystemSettingsData) || {};

  const { data: rawPlugins } = useApi<
    | { plugins: Array<{ name: string; enabled: boolean }> }
    | Array<{ name: string; enabled: boolean }>
  >("/api/plugins");

  const enabledPluginNames = React.useMemo(() => {
    const list = Array.isArray(rawPlugins)
      ? rawPlugins
      : Array.isArray(rawPlugins?.plugins)
        ? rawPlugins.plugins
        : [];
    return new Set(list.filter((p) => p.enabled !== false).map((p) => p.name));
  }, [rawPlugins]);

  const hasPagesPlugin = enabledPluginNames.has("plugin-pages");

  const visiblePluginTabs = React.useMemo(
    () => pluginTabs.filter((tab) => !tab.pluginName || enabledPluginNames.has(tab.pluginName)),
    [pluginTabs, enabledPluginNames],
  );

  const validTabIds = React.useMemo(
    () => new Set(["general", "theme", ...visiblePluginTabs.map((t) => t.id)]),
    [visiblePluginTabs],
  );

  const [activeTab, setActiveTab] = React.useState<string>(() =>
    initialTab && validTabIds.has(initialTab) ? initialTab : "general",
  );

  const appliedInitialTabRef = React.useRef<string | null>(
    initialTab && validTabIds.has(initialTab) ? initialTab : null,
  );

  React.useEffect(() => {
    if (!initialTab) {
      if (appliedInitialTabRef.current !== null) {
        appliedInitialTabRef.current = null;
        setActiveTab("general");
      }
      return;
    }
    if (appliedInitialTabRef.current !== initialTab && validTabIds.has(initialTab)) {
      appliedInitialTabRef.current = initialTab;
      setActiveTab(initialTab);
    }
  }, [initialTab, validTabIds]);

  React.useEffect(() => {
    if (!validTabIds.has(activeTab)) {
      setActiveTab("general");
    }
  }, [validTabIds, activeTab]);

  const handleTabSelect = React.useCallback(
    (tabId: string) => {
      setActiveTab(tabId);
      onTabChange?.(tabId);
    },
    [onTabChange],
  );

  const activePluginTab = visiblePluginTabs.find((tab) => tab.id === activeTab);
  const isCoreTab = !activePluginTab;

  const [inputData, setInputData] = React.useState<SettingsFormData>({
    adminTitle: "",
    siteTitle: "",
    siteDescription: "",
    primaryColor: "#3b82f6",
    fontFamily: "Inter",
    defaultTheme: "dark",
    footerText: "",
    allowRegistration: true,
    sessionTimeoutMinutes: 60,
  });

  const [isSubmitting, setIsSubmitting] = React.useState(false);

  React.useEffect(() => {
    if (settings && Object.keys(settings).length > 0) {
      setInputData({
        adminTitle: settings.adminTitle || settings.siteTitle || "CMS Core",
        siteTitle: settings.siteTitle || "CMS Core",
        siteDescription: settings.siteDescription || "Headless CMS Engine",
        primaryColor: settings.primaryColor || "#3b82f6",
        fontFamily: settings.fontFamily || "Inter",
        defaultTheme: settings.defaultTheme || "dark",
        footerText: settings.footerText || "",
        allowRegistration: settings.allowRegistration ?? true,
        sessionTimeoutMinutes: settings.sessionTimeoutMinutes ?? 60,
      });
    }
  }, [settings]);

  const handleInputChange = (patch: Partial<SettingsFormData>) => {
    setInputData((prev) => ({ ...prev, ...patch }));
  };

  const handleSave = async (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    setIsSubmitting(true);

    try {
      const payload = {
        adminTitle: inputData.adminTitle.trim(),
        siteTitle: inputData.siteTitle.trim() || inputData.adminTitle.trim() || "CMS Core",
        siteDescription: inputData.siteDescription.trim(),
        primaryColor: inputData.primaryColor,
        brandColor: inputData.primaryColor,
        fontFamily: inputData.fontFamily,
        brandFont: inputData.fontFamily,
        defaultTheme: inputData.defaultTheme,
        footerText: inputData.footerText.trim(),
        allowRegistration: inputData.allowRegistration,
        sessionTimeoutMinutes: inputData.sessionTimeoutMinutes,
      };

      const updated = await api.put<{ settings: SystemSettingsData }>("/settings", payload);

      toast.success("Settings saved successfully");
      await globalMutate("/api/settings", updated, { revalidate: true });
    } catch (err: unknown) {
      toast.error(err instanceof Error ? err.message : "Failed to update settings");
    } finally {
      setIsSubmitting(false);
    }
  };

  useSaveShortcut(handleSave, isCoreTab);

  if (isLoading) {
    return (
      <div className="space-y-6">
        <Skeleton className="h-10 w-48" />
        <Skeleton className="h-48 w-full rounded-2xl" />
        <Skeleton className="h-48 w-full rounded-2xl" />
      </div>
    );
  }

  return (
    <div className="space-y-6 pb-12">
      {/* Header Bar */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="text-xl font-bold tracking-tight text-foreground">System Settings</h1>
          <p className="text-xs text-muted-foreground mt-0.5">
            Manage global application branding, appearance, and security defaults.
          </p>
        </div>

        {isCoreTab && (
          <Button
            type="submit"
            form="settings-form"
            loading={isSubmitting}
            iconStart={<Save />}
            shortcut="save"
          >
            {isSubmitting ? "Saving..." : "Save Settings"}
          </Button>
        )}
      </div>

      {/* Navigation Tabs */}
      <div className="flex flex-wrap items-center gap-2 p-1 rounded-xl border border-border/80 bg-muted/40 w-fit max-w-full">
        <button
          type="button"
          onClick={() => handleTabSelect("general")}
          className={`py-1.5 px-3 rounded-lg text-xs font-semibold transition-all flex items-center justify-center gap-2 cursor-pointer ${
            activeTab === "general"
              ? "bg-card text-foreground shadow-xs border border-border/80"
              : "text-muted-foreground hover:text-foreground"
          }`}
        >
          <Globe className="size-3.5" />
          <span>General & Identity</span>
        </button>

        <button
          type="button"
          onClick={() => handleTabSelect("theme")}
          className={`py-1.5 px-3 rounded-lg text-xs font-semibold transition-all flex items-center justify-center gap-2 cursor-pointer ${
            activeTab === "theme"
              ? "bg-card text-foreground shadow-xs border border-border/80"
              : "text-muted-foreground hover:text-foreground"
          }`}
        >
          <Palette className="size-3.5" />
          <span>Theme & Branding</span>
        </button>

        {visiblePluginTabs.map((tab) => (
          <button
            key={tab.id}
            type="button"
            onClick={() => handleTabSelect(tab.id)}
            className={`py-1.5 px-3 rounded-lg text-xs font-semibold transition-all flex items-center justify-center gap-2 cursor-pointer ${
              activeTab === tab.id
                ? "bg-card text-foreground shadow-xs border border-border/80"
                : "text-muted-foreground hover:text-foreground"
            }`}
          >
            {tab.icon}
            <span>{tab.label}</span>
          </button>
        ))}
      </div>

      {/* Tab 1: General & Security Settings */}
      {activeTab === "general" && (
        <GeneralSettingsTab
          inputData={inputData}
          onChange={handleInputChange}
          onSubmit={handleSave}
          hasPagesPlugin={hasPagesPlugin}
        />
      )}

      {/* Tab 2: Theme & Appearance */}
      {activeTab === "theme" && (
        <ThemeSettingsTab
          inputData={inputData}
          onChange={handleInputChange}
          onSubmit={handleSave}
          hasPagesPlugin={hasPagesPlugin}
        />
      )}

      {/* Plugin Settings Tabs */}
      {activePluginTab && activePluginTab.content}
    </div>
  );
}
