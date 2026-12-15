import { movedCategory, withCategoryOrder, withProjectCategory, withProjectPinned } from "@myrel/client";
import type { Project, ProjectCategory } from "@myrel/protocol";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { platform } from "./platform";
import { useSession } from "./session";

/** The mutation key of changes to the person's own project list: pins and categories. */
const CHANGE = ["project-list"];

/**
 * The signed-in person's project categories, of every scope (the app has no org switcher yet); null while
 * unknown and on servers without them.
 */
export function useProjectCategories(): ProjectCategory[] | null {
  const { api, server } = useSession();
  return useQuery({ queryKey: ["project-categories", server], queryFn: () => api.listProjectCategories() }).data ?? null;
}

/** Changes to the person's project list, each shown at once and corrected by the server's answer. */
export function useProjectListActions() {
  const { api, server } = useSession();
  const queryClient = useQueryClient();
  const projectsKey = ["projects", server];
  const categoriesKey = ["project-categories", server];
  // Only once the last of several quick changes has settled: an answer read before a later one arrived
  // would put the list back for a moment.
  const refresh = async () => {
    if (queryClient.isMutating({ mutationKey: CHANGE }) > 1) return;
    await Promise.all([queryClient.invalidateQueries({ queryKey: projectsKey, exact: true }), queryClient.invalidateQueries({ queryKey: categoriesKey })]);
  };
  const change = async <T,>(key: string[], next: (before: T) => T) => {
    await queryClient.cancelQueries({ queryKey: key, exact: true });
    const before = queryClient.getQueryData<T>(key);
    if (before) queryClient.setQueryData(key, next(before));
    return { before };
  };

  const pin = useMutation({
    mutationKey: CHANGE,
    mutationFn: ({ id, pinned }: { id: string; pinned: boolean }) => api.pinProject(id, pinned),
    onMutate: ({ id, pinned }) => change<Project[]>(projectsKey, (all) => withProjectPinned(all, id, pinned)),
    onError: (_error, _input, context) => {
      if (context?.before) queryClient.setQueryData(projectsKey, context.before);
    },
    onSettled: refresh,
  });

  /** Files a project under one of the categories, or none. */
  const assign = useMutation({
    mutationKey: CHANGE,
    mutationFn: ({ projectId, categoryId }: { projectId: string; categoryId: string | null }) => api.setProjectCategory(projectId, categoryId),
    onMutate: ({ projectId, categoryId }) => change<Project[]>(projectsKey, (all) => withProjectCategory(all, projectId, categoryId)),
    onError: (_error, _input, context) => {
      if (context?.before) queryClient.setQueryData(projectsKey, context.before);
    },
    onSettled: refresh,
  });

  /** Makes a category, with a project in it when it was asked for from that project's menu. */
  const create = useMutation({
    mutationKey: CHANGE,
    mutationFn: async ({ name, project }: { name: string; project: Project | null }) => {
      const category = await api.createProjectCategory({ name, organizationId: project?.organizationId ?? null });
      queryClient.setQueryData<ProjectCategory[] | null>(categoriesKey, (all) => [...(all ?? []), category]);
      if (project) await assign.mutateAsync({ projectId: project.id, categoryId: category.id });
      return category;
    },
    onSettled: refresh,
  });

  const rename = useMutation({
    mutationKey: CHANGE,
    mutationFn: ({ id, name }: { id: string; name: string }) => api.renameProjectCategory(id, name),
    onSuccess: (category) =>
      queryClient.setQueryData<ProjectCategory[] | null>(categoriesKey, (all) => all?.map((c) => (c.id === category.id ? category : c)) ?? null),
    onSettled: refresh,
  });

  const reorder = useMutation({
    mutationKey: CHANGE,
    mutationFn: ({ organizationId, ids }: { organizationId: string | null; ids: string[] }) => api.orderProjectCategories(organizationId, ids),
    onMutate: ({ organizationId, ids }) => change<ProjectCategory[]>(categoriesKey, (all) => withCategoryOrder(all, organizationId, ids)),
    onError: (_error, _input, context) => {
      if (context?.before) queryClient.setQueryData(categoriesKey, context.before);
    },
    onSettled: refresh,
  });

  const remove = useMutation({
    mutationKey: CHANGE,
    mutationFn: (id: string) => api.deleteProjectCategory(id),
    onSuccess: (_answer, id) => queryClient.setQueryData<ProjectCategory[] | null>(categoriesKey, (all) => all?.filter((c) => c.id !== id) ?? null),
    onSettled: refresh,
  });

  /** Moves a category one step among its scope's. */
  const move = (category: ProjectCategory, siblings: ProjectCategory[], step: -1 | 1) =>
    reorder.mutate({ organizationId: category.organizationId, ids: movedCategory(siblings.map((c) => c.id), category.id, step) });

  return { pin, assign, create, rename, remove, move };
}

const FOLDED = "foldedCategories";

function parse(saved: string | null): string[] {
  try {
    const value: unknown = JSON.parse(saved ?? "[]");
    return Array.isArray(value) ? value.filter((x) => typeof x === "string") : [];
  } catch {
    return [];
  }
}

/** Which headings are folded, kept on this device; the projects without a category fold under "other". */
export function useFolded(): [Set<string>, (key: string, folded: boolean) => void] {
  const [folded, setFolded] = useState<Set<string>>(new Set());
  useEffect(() => {
    let gone = false;
    const load = async () => {
      const saved = parse(await platform.storage.get(FOLDED));
      if (!gone) setFolded(new Set(saved));
    };
    void load().catch(() => {});
    return () => {
      gone = true;
    };
  }, []);
  const set = (key: string, fold: boolean) => {
    const next = new Set(folded);
    if (fold) next.add(key);
    else next.delete(key);
    setFolded(next);
    const save = async () => platform.storage.set(FOLDED, JSON.stringify([...next]));
    void save().catch(() => {});
  };
  return [folded, set];
}
