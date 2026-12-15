import type { Project, ProjectCategory } from "@myrel/protocol";
import { describe, expect, it } from "vitest";
import { groupProjects, hiddenCounts, movedCategory, withCategoryOrder, withProjectCategory } from "../src/project-categories";

const project = (id: string, over: Partial<Project> = {}): Project => ({ id, name: id, role: "owner", createdAt: "2026-12-01T00:00:00.000Z", ...over });
const category = (id: string, organizationId: string | null = null): ProjectCategory => ({ id, name: id, organizationId });
const shape = (projects: Project[], categories: ProjectCategory[]) => {
  const { pinned, groups } = groupProjects(projects, categories);
  return { pinned: pinned.map((p) => p.id), groups: groups.map((g) => [g.category?.id ?? null, g.projects.map((p) => p.id)]) };
};

describe("groupProjects", () => {
  it("keeps pins above the headings and the list's order inside them", () => {
    const list = [project("pin", { pinned: true, categoryId: "x" }), project("b", { categoryId: "x" }), project("loose"), project("a", { categoryId: "x" })];
    expect(shape(list, [category("y"), category("x")])).toEqual({
      pinned: ["pin"],
      groups: [
        ["y", []],
        ["x", ["b", "a"]],
        [null, ["loose"]],
      ],
    });
  });

  it("lists a project whose category is unknown or of another scope without one", () => {
    const list = [project("gone", { categoryId: "deleted" }), project("moved", { categoryId: "x", organizationId: "org" })];
    expect(shape(list, [category("x")]).groups).toEqual([
      ["x", []],
      [null, ["gone", "moved"]],
    ]);
  });

  it("has no last group when every project has a category", () => {
    expect(shape([project("a", { categoryId: "x" })], [category("x")]).groups).toEqual([["x", ["a"]]]);
  });
});

describe("project category helpers", () => {
  it("adds up what a folded heading hides", () => {
    expect(hiddenCounts([project("a", { activity: { working: 1, waiting: 2 } }), project("b"), project("c", { activity: { working: 0, waiting: 1 } })])).toEqual({ working: 1, waiting: 3 });
  });

  it("moves a category one step and stops at the ends", () => {
    expect(movedCategory(["a", "b", "c"], "c", -1)).toEqual(["a", "c", "b"]);
    expect(movedCategory(["a", "b", "c"], "a", 1)).toEqual(["b", "a", "c"]);
    expect(movedCategory(["a", "b"], "a", -1)).toEqual(["a", "b"]);
    expect(movedCategory(["a", "b"], "b", 1)).toEqual(["a", "b"]);
  });

  it("orders one scope and leaves the others", () => {
    const all = [category("a"), category("o", "org"), category("b")];
    expect(withCategoryOrder(all, null, ["b", "a"]).map((c) => c.id)).toEqual(["o", "b", "a"]);
  });

  it("changes one project's category", () => {
    expect(withProjectCategory([project("a"), project("b")], "b", "x").map((p) => p.categoryId)).toEqual([undefined, "x"]);
  });
});
