import type { MessageKey } from "@myrel/i18n";
import { Folder, ListChecks, type LucideIcon, Plug, Settings2, Sparkles, Users } from "lucide-react-native";

/** The project settings' sections, in the web's tab order (apps/web/src/components/project-settings.tsx). */
export const PROJECT_SETTINGS_SECTIONS = ["general", "work", "model", "checks", "tools", "members"] as const;
export type ProjectSettingsSection = (typeof PROJECT_SETTINGS_SECTIONS)[number];

export const SECTION_INFO: Record<ProjectSettingsSection, { label: MessageKey; icon: LucideIcon }> = {
  general: { label: "projectSettings.tab.general", icon: Settings2 },
  work: { label: "projectSettings.tab.work", icon: Folder },
  model: { label: "projectSettings.tab.model", icon: Sparkles },
  checks: { label: "projectSettings.tab.checks", icon: ListChecks },
  tools: { label: "projectSettings.tab.tools", icon: Plug },
  members: { label: "projectSettings.tab.members", icon: Users },
};

/** Sections that were merged into others, so an older link still opens the right page. */
const FORMER: Record<string, ProjectSettingsSection> = { folders: "work", github: "tools", connectors: "tools", skills: "tools" };

/** The section a route param names, today's or a former one; general for anything else. */
export function sectionOf(value: string | undefined): ProjectSettingsSection {
  if ((PROJECT_SETTINGS_SECTIONS as readonly string[]).includes(value ?? "")) return value as ProjectSettingsSection;
  return FORMER[value ?? ""] ?? "general";
}
