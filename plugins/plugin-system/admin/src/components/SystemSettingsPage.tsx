"use client";

import { SettingsEditor, type PluginSettingsTab } from "./SettingsEditor";

export interface SystemSettingsPageProps {
  pluginTabs?: PluginSettingsTab[] | undefined;
  initialTab?: string | undefined;
  onTabChange?: ((tabId: string) => void) | undefined;
}

export function SystemSettingsPage({
  pluginTabs,
  initialTab,
  onTabChange,
}: SystemSettingsPageProps = {}) {
  return (
    <div className="space-y-6 animate-in fade-in duration-300">
      <SettingsEditor pluginTabs={pluginTabs} initialTab={initialTab} onTabChange={onTabChange} />
    </div>
  );
}
