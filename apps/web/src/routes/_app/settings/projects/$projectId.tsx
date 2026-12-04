import { createFileRoute, redirect } from "@tanstack/react-router";
import { projectSettingsTab } from "../../../../components/project-settings";

/**
 * Project settings used to have a page of their own here. They now open only over the project
 * itself, so this address (in emails, thread messages, the mobile app and GitHub or connector
 * sign-ins that started here) opens the project with its settings dialog on the right tab:
 * `?tab=` names it, `?github=` and `?connector=`/`?result=` come back from a sign-in.
 */
export const Route = createFileRoute("/_app/settings/projects/$projectId")({
  beforeLoad: ({ params, search }) => {
    const s = search as Record<string, unknown>;
    const text = (v: unknown) => (typeof v === "string" ? v : undefined);
    const github = text(s.github);
    const connectorId = text(s.connector);
    const connectorResult = text(s.result);
    const signIn = github || connectorId || connectorResult;
    throw redirect({
      to: "/projects/$projectId",
      params: { projectId: params.projectId },
      search: { settings: signIn ? "tools" : (projectSettingsTab(s.tab) ?? "general"), github, connectorId, connectorResult },
      replace: true,
    });
  },
});
