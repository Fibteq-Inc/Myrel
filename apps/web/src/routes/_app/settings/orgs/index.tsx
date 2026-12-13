import { createFileRoute } from "@tanstack/react-router";
import { OrgsSettings } from "../../../../components/org-settings";

export const Route = createFileRoute("/_app/settings/orgs/")({
  component: OrgsSettings,
});
