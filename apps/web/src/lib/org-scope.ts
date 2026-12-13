import type { Organization, Project } from "@myrel/protocol";
import { useQuery } from "@tanstack/react-query";
import { useCallback, useEffect, useSyncExternalStore } from "react";
import { api, orgsQuery, projectsQuery, queryClient } from "./api";

/**
 * The org switcher's choice: the person's own projects ("personal") or one organization's. The
 * sidebar, Home, Artifacts and Usage show only the projects in it (İsmail, 2026-12-13). Kept on this
 * device, like the language.
 */
export type OrgScope = "personal" | (string & {});

const KEY = "myrel.orgScope";
const listeners = new Set<() => void>();

/**
 * Points the API client's home chat at a scope (an organization's id, or null for the person's own),
 * dropping the chat cached for the one before, so Home shows the picked scope's chat.
 */
export function setHomeScope(scope: string | null) {
  if (api.homeScope === scope) return;
  api.homeScope = scope;
  void queryClient.resetQueries({ queryKey: ["home"] });
}

function read(): string | null {
  try {
    return localStorage.getItem(KEY);
  } catch {
    return null;
  }
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  const onStorage = (e: StorageEvent) => e.key === KEY && listener();
  window.addEventListener("storage", onStorage);
  return () => {
    listeners.delete(listener);
    window.removeEventListener("storage", onStorage);
  };
}

export function saveOrgScope(scope: OrgScope) {
  try {
    localStorage.setItem(KEY, scope);
  } catch {
    // Private mode: the choice lasts until reload.
  }
  for (const l of listeners) l();
}

/** The scope a project is in. */
export function scopeOf(project: Pick<Project, "organizationId">): OrgScope {
  return project.organizationId ?? "personal";
}

export type OrgScopeState = {
  scope: OrgScope;
  /** The organization chosen, or null for the person's own projects. */
  org: Organization | null;
  /** Every organization the person is in; none means no switcher and no filtering. */
  orgs: Organization[];
  setScope: (scope: OrgScope) => void;
  /** The projects in the scope, in the order given. */
  inScope: <P extends Pick<Project, "organizationId">>(projects: P[]) => P[];
};

/**
 * The chosen scope. A saved choice that no longer fits (they left the organization) falls back to
 * their own projects, or to their first organization when they have none of their own.
 */
export function useOrgScope(): OrgScopeState {
  const { data: orgs } = useQuery(orgsQuery);
  const { data: projects } = useQuery(projectsQuery);
  const saved = useSyncExternalStore(subscribe, read, () => null);
  const list = orgs ?? [];
  let scope: OrgScope;
  if (!orgs) scope = saved ?? "personal"; // Not loaded yet: trust the saved choice rather than flash another.
  else if (list.length === 0) scope = "personal";
  else if (saved === "personal" || list.some((o) => o.id === saved)) scope = saved!;
  else scope = projects?.some((p) => !p.organizationId) || !list[0] ? "personal" : list[0].id;
  const org = list.find((o) => o.id === scope) ?? null;
  const filtering = list.length > 0;
  // The server keeps one home coordinator per scope; the home chat follows the switcher.
  const homeScope = org?.id ?? (orgs ? null : saved && saved !== "personal" ? saved : null);
  useEffect(() => setHomeScope(homeScope), [homeScope]);
  const inScope = useCallback(
    <P extends Pick<Project, "organizationId">>(ps: P[]) => (filtering ? ps.filter((p) => scopeOf(p) === scope) : ps),
    [filtering, scope],
  );
  return { scope, org, orgs: list, setScope: saveOrgScope, inScope };
}

// Until the organizations load, the home chat asks for the scope saved on this device.
{
  const saved = read();
  api.homeScope = saved && saved !== "personal" ? saved : null;
}
