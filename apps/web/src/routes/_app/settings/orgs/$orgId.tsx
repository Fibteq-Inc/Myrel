import { createFileRoute } from "@tanstack/react-router";
import { OrgPage, type OrgTab } from "../../../../components/org-settings";

type OrgSearch = { tab?: OrgTab };

export const Route = createFileRoute("/_app/settings/orgs/$orgId")({
  validateSearch: (s: Record<string, unknown>): OrgSearch => (s.tab === "members" ? { tab: "members" } : {}),
  component: OrgSettingsPage,
});

function OrgSettingsPage() {
  const { orgId } = Route.useParams();
  const { tab = "general" } = Route.useSearch();
  const navigate = Route.useNavigate();
  return <OrgPage orgId={orgId} tab={tab} onTab={(next) => void navigate({ search: next === "general" ? {} : { tab: next }, replace: true })} />;
}
