import type { ReactNode } from "react";

export interface PluginSettingsTab {
  id: string;
  label: string;
  pluginName?: string | undefined;
  icon?: ReactNode | undefined;
  content: ReactNode;
}

export interface SystemSettingsData {
  adminTitle?: string;
  siteTitle?: string;
  siteDescription?: string;
  primaryColor?: string;
  fontFamily?: string;
  defaultTheme?: string;
  footerText?: string;
  allowRegistration?: boolean;
  sessionTimeoutMinutes?: number;
}

export interface SettingsFormData {
  adminTitle: string;
  siteTitle: string;
  siteDescription: string;
  primaryColor: string;
  fontFamily: string;
  defaultTheme: string;
  footerText: string;
  allowRegistration: boolean;
  sessionTimeoutMinutes: number;
}
