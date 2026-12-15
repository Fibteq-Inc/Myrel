import type { Project, ProjectCategory } from "@myrel/protocol";

/** A heading in the project list and the projects under it. */
export type ProjectGroup = {
  /** Null = the projects without a category, listed last. */
  category: ProjectCategory | null;
  projects: Project[];
};

export type GroupedProjects = {
  /** Above every heading, wherever each is filed. */
  pinned: Project[];
  /** One group per category in the person's order, empty ones too, then the rest if there are any. */
  groups: ProjectGroup[];
};

/**
 * One scope's project list under the person's categories (İsmail, 2026-12-15): pinned projects stay on top,
 * outside the headings, so a project is listed once; the others keep the list's own order inside their
 * category. A category this list does not know (deleted or made elsewhere a moment ago) counts as none.
 */
export function groupProjects(projects: Project[], categories: ProjectCategory[]): GroupedProjects {
  const pinned = projects.filter((p) => p.pinned);
  const rest = projects.filter((p) => !p.pinned);
  const fits = (p: Project, c: ProjectCategory) => p.categoryId === c.id && (p.organizationId ?? null) === c.organizationId;
  const groups: ProjectGroup[] = categories.map((category) => ({ category, projects: rest.filter((p) => fits(p, category)) }));
  const other = rest.filter((p) => !categories.some((c) => fits(p, c)));
  if (other.length > 0) groups.push({ category: null, projects: other });
  return { pinned, groups };
}

/** How many of a project's threads are at work and how many wait on the person, as its row shows them. */
export function projectCounts(project: Project): { working: number; waiting: number } {
  return {
    working: project.live ? project.live.filter((l) => l.state === "working").length : (project.activity?.working ?? 0),
    waiting: project.activity?.waiting ?? 0,
  };
}

/** The counts a folded heading carries for the projects it hides. */
export function hiddenCounts(projects: Project[]): { working: number; waiting: number } {
  return projects.map(projectCounts).reduce((sum, c) => ({ working: sum.working + c.working, waiting: sum.waiting + c.waiting }), { working: 0, waiting: 0 });
}

/** The list with one project's category changed, for a cached list before the server answers. */
export function withProjectCategory(projects: Project[], id: string, categoryId: string | null): Project[] {
  return projects.map((p) => (p.id === id ? { ...p, categoryId } : p));
}

/** A scope's category ids with one moved a step up or down; the same order when it is already at that end. */
export function movedCategory(ids: string[], id: string, step: -1 | 1): string[] {
  const from = ids.indexOf(id);
  const to = from + step;
  if (from < 0 || to < 0 || to >= ids.length) return ids;
  const next = ids.filter((x) => x !== id);
  next.splice(to, 0, id);
  return next;
}

/** Every category with one scope's put in the order of `ids`, for a cached list before the server answers. */
export function withCategoryOrder(categories: ProjectCategory[], organizationId: string | null, ids: string[]): ProjectCategory[] {
  const place = (c: ProjectCategory) => (ids.includes(c.id) ? ids.indexOf(c.id) : ids.length);
  return [
    ...categories.filter((c) => c.organizationId !== organizationId),
    ...categories.filter((c) => c.organizationId === organizationId).sort((a, b) => place(a) - place(b)),
  ];
}
