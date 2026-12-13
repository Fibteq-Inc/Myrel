/**
 * A person has one home coordinator per scope of the org switcher (İsmail, 2026-12-13: Home follows
 * the switcher): one over their own projects, named by their user id as before, and one per
 * organization they are in, named `<userId>:<organizationId>`. Each keeps its own chat and sees only
 * the projects in its scope.
 */
export function homeAgentName(userId: string, organizationId: string | null): string {
  return organizationId ? `${userId}:${organizationId}` : userId;
}

export function parseHomeAgentName(name: string): { userId: string; organizationId: string | null } {
  const at = name.indexOf(":");
  return at < 0 ? { userId: name, organizationId: null } : { userId: name.slice(0, at), organizationId: name.slice(at + 1) };
}

/** Whether a project belongs to a home coordinator's scope. */
export function inHomeScope(project: { organizationId?: string | null }, organizationId: string | null): boolean {
  return (project.organizationId ?? null) === organizationId;
}
