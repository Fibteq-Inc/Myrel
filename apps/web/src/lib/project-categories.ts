import { movedCategory, withCategoryOrder, withProjectCategory } from "@myrel/client";
import type { Project, ProjectCategory } from "@myrel/protocol";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useMemo, useSyncExternalStore } from "react";
import { api, PROJECT_LIST_CHANGE, projectCategoriesQuery, projectsQuery, refreshProjectList } from "./api";
import type { OrgScope } from "./org-scope";

/** The signed-in person's categories in one scope, or in every scope; null while unknown and on servers without them. */
export function useProjectCategories(scope?: OrgScope): ProjectCategory[] | null {
  const { data } = useQuery(projectCategoriesQuery);
  return useMemo(() => {
    if (!data) return null;
    if (scope === undefined) return data;
    return data.filter((c) => (c.organizationId ?? "personal") === scope);
  }, [data, scope]);
}

/** Changes to the person's categories, each shown at once and corrected by the server's answer. */
export function useCategoryActions() {
  const queryClient = useQueryClient();
  const key = projectCategoriesQuery.queryKey;

  /** Files a project under one of the categories, or none. */
  const assign = useMutation({
    mutationKey: PROJECT_LIST_CHANGE,
    mutationFn: ({ projectId, categoryId }: { projectId: string; categoryId: string | null }) => api.setProjectCategory(projectId, categoryId),
    onMutate: async ({ projectId, categoryId }) => {
      await queryClient.cancelQueries({ queryKey: projectsQuery.queryKey, exact: true });
      const before = queryClient.getQueryData<Project[]>(projectsQuery.queryKey);
      if (before) queryClient.setQueryData(projectsQuery.queryKey, withProjectCategory(before, projectId, categoryId));
      return { before };
    },
    onError: (_error, _input, context) => {
      if (context?.before) queryClient.setQueryData(projectsQuery.queryKey, context.before);
    },
    onSettled: refreshProjectList,
  });

  /** Makes a category, with a project in it when it was asked for from that project's menu. */
  const create = useMutation({
    mutationKey: PROJECT_LIST_CHANGE,
    mutationFn: async ({ name, organizationId, projectId }: { name: string; organizationId: string | null; projectId: string | null }) => {
      const category = await api.createProjectCategory({ name, organizationId });
      queryClient.setQueryData<ProjectCategory[] | null>(key, (all) => [...(all ?? []), category]);
      if (projectId) await assign.mutateAsync({ projectId, categoryId: category.id });
      return category;
    },
    onSettled: refreshProjectList,
  });

  const rename = useMutation({
    mutationKey: PROJECT_LIST_CHANGE,
    mutationFn: ({ id, name }: { id: string; name: string }) => api.renameProjectCategory(id, name),
    onSuccess: (category) => queryClient.setQueryData<ProjectCategory[] | null>(key, (all) => all?.map((c) => (c.id === category.id ? category : c)) ?? null),
    onSettled: refreshProjectList,
  });

  const reorder = useMutation({
    mutationKey: PROJECT_LIST_CHANGE,
    mutationFn: ({ organizationId, ids }: { organizationId: string | null; ids: string[] }) => api.orderProjectCategories(organizationId, ids),
    onMutate: async ({ organizationId, ids }) => {
      await queryClient.cancelQueries({ queryKey: key });
      const before = queryClient.getQueryData<ProjectCategory[] | null>(key);
      if (before) queryClient.setQueryData(key, withCategoryOrder(before, organizationId, ids));
      return { before };
    },
    onError: (_error, _input, context) => {
      if (context?.before) queryClient.setQueryData(key, context.before);
    },
    onSettled: refreshProjectList,
  });

  const remove = useMutation({
    mutationKey: PROJECT_LIST_CHANGE,
    mutationFn: (id: string) => api.deleteProjectCategory(id),
    onSuccess: (_answer, id) => {
      queryClient.setQueryData<ProjectCategory[] | null>(key, (all) => all?.filter((c) => c.id !== id) ?? null);
      setFolded(id, false);
    },
    onSettled: refreshProjectList,
  });

  /** Moves a category one step among its scope's. */
  const move = (category: ProjectCategory, siblings: ProjectCategory[], step: -1 | 1) =>
    reorder.mutate({ organizationId: category.organizationId, ids: movedCategory(siblings.map((c) => c.id), category.id, step) });

  return { assign, create, rename, remove, move };
}

/** Which headings are folded, kept on this device like the org switcher's choice. */
const KEY = "myrel.foldedCategories";
const listeners = new Set<() => void>();
/** What was saved when storage refuses writes (private mode): it lasts until reload. */
let unsaved: string | null = null;

function read(): string {
  if (unsaved !== null) return unsaved;
  try {
    return localStorage.getItem(KEY) ?? "[]";
  } catch {
    return "[]";
  }
}

function parse(saved: string): string[] {
  try {
    const value: unknown = JSON.parse(saved);
    return Array.isArray(value) ? value.filter((x) => typeof x === "string") : [];
  } catch {
    return [];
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

/** The key the projects without a category fold under, one per scope. */
export const otherKey = (scope: OrgScope) => `other:${scope}`;

export function setFolded(key: string, folded: boolean) {
  const rest = parse(read()).filter((k) => k !== key);
  const next = JSON.stringify(folded ? [...rest, key] : rest);
  try {
    localStorage.setItem(KEY, next);
    unsaved = null;
  } catch {
    unsaved = next;
  }
  for (const l of listeners) l();
}

export function useFolded(): Set<string> {
  const saved = useSyncExternalStore(subscribe, read, () => "[]");
  return useMemo(() => new Set(parse(saved)), [saved]);
}
