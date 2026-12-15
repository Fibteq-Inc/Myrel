import { MAX_PROJECT_CATEGORIES, type Project, type ProjectCategory } from "@myrel/protocol";
import { env } from "cloudflare:test";
import { exports } from "cloudflare:workers";
import { describe, expect, it } from "vitest";

const BASE = "http://myrel.test";

async function call<T = Record<string, unknown>>(method: string, path: string, token: string, body?: unknown): Promise<{ status: number; body: T }> {
  const headers = new Headers({ authorization: `Bearer ${token}` });
  if (body !== undefined) headers.set("content-type", "application/json");
  const res = await exports.default.fetch(new Request(`${BASE}${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) }));
  const text = await res.text();
  return { status: res.status, body: (text ? JSON.parse(text) : null) as T };
}

async function signUp() {
  const email = `u${crypto.randomUUID()}@example.com`;
  const res = await exports.default.fetch(
    new Request(`${BASE}/api/auth/sign-up/email`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email, password: "correct-horse-battery", name: "T" }),
    }),
  );
  const { user } = (await res.json()) as { user: { id: string } };
  return { token: res.headers.get("set-auth-token")!, id: user.id };
}

const createProject = async (token: string, name: string, organizationId?: string) =>
  (await call<{ project: Project }>("POST", "/api/projects", token, { name, organizationId })).body.project;
const createCategory = async (token: string, name: string, organizationId?: string) =>
  (await call<{ category: ProjectCategory }>("POST", "/api/project-categories", token, { name, organizationId })).body.category;
const createOrg = async (token: string) =>
  (await call<{ id: string }>("POST", "/api/auth/organization/create", token, { name: "Acme", slug: `acme-${crypto.randomUUID()}` })).body.id;
const names = async (token: string) =>
  (await call<{ categories: ProjectCategory[] }>("GET", "/api/project-categories", token)).body.categories.map((c) => c.name);
const put = (token: string, projectId: string, categoryId: string | null) => call("PUT", `/api/projects/${projectId}/category`, token, { categoryId });
const categoryOf = async (token: string, projectId: string) =>
  (await call<{ projects: Project[] }>("GET", "/api/projects", token)).body.projects.find((p) => p.id === projectId)?.categoryId;

describe("project categories", () => {
  it("creates, renames, orders and deletes a person's categories", async () => {
    const me = await signUp();
    expect(await names(me.token)).toEqual([]);
    const a = await createCategory(me.token, "  Product ");
    const b = await createCategory(me.token, "Clients");
    const c = await createCategory(me.token, "Internal");
    expect(a).toMatchObject({ name: "Product", organizationId: null });
    expect(await names(me.token)).toEqual(["Product", "Clients", "Internal"]);

    expect((await call("PATCH", `/api/project-categories/${b.id}`, me.token, { name: "Customers" })).body).toMatchObject({ category: { name: "Customers" } });
    // One left out keeps its place after the ones named; ids that are not the person's are ignored.
    await call("PUT", "/api/project-categories/order", me.token, { ids: [c.id, "pcat_other", a.id] });
    expect(await names(me.token)).toEqual(["Internal", "Product", "Customers"]);
    // A new one goes last.
    await createCategory(me.token, "New");
    expect(await names(me.token)).toEqual(["Internal", "Product", "Customers", "New"]);

    expect((await call("DELETE", `/api/project-categories/${a.id}`, me.token)).status).toBe(204);
    expect((await call("DELETE", `/api/project-categories/${a.id}`, me.token)).status).toBe(404);
    expect(await names(me.token)).toEqual(["Internal", "Customers", "New"]);
  });

  it("files a project for one person only and keeps it when the category goes", async () => {
    const me = await signUp();
    const other = await signUp();
    const project = await createProject(me.token, "Shared");
    expect(project.categoryId).toBeNull();
    await env.DB.prepare("INSERT INTO project_members (project_id, user_id, role, created_at) VALUES (?1, ?2, 'member', ?3)").bind(project.id, other.id, Date.now()).run();
    const mine = await createCategory(me.token, "Mine");

    const res = await put(me.token, project.id, mine.id);
    expect(res).toMatchObject({ status: 200, body: { project: { categoryId: mine.id } } });
    expect(await categoryOf(me.token, project.id)).toBe(mine.id);
    expect(await categoryOf(other.token, project.id)).toBeNull();

    // Pinning leaves it filed, so unpinning returns it there.
    await call("PUT", `/api/projects/${project.id}/pin`, me.token, { pinned: true });
    expect(await categoryOf(me.token, project.id)).toBe(mine.id);

    await call("DELETE", `/api/project-categories/${mine.id}`, me.token);
    expect(await categoryOf(me.token, project.id)).toBeNull();
  });

  it("refuses someone else's category, project and bad input", async () => {
    const me = await signUp();
    const stranger = await signUp();
    const project = await createProject(me.token, "Mine");
    const theirs = await createCategory(stranger.token, "Theirs");
    const mine = await createCategory(me.token, "Mine");
    expect((await put(me.token, project.id, theirs.id)).status).toBe(404);
    expect((await put(stranger.token, project.id, theirs.id)).status).toBe(404);
    expect((await call("PATCH", `/api/project-categories/${theirs.id}`, me.token, { name: "x" })).status).toBe(404);
    expect((await call("DELETE", `/api/project-categories/${theirs.id}`, me.token)).status).toBe(404);
    expect(await names(stranger.token)).toEqual(["Theirs"]);
    expect((await call("POST", "/api/project-categories", me.token, { name: "   " })).status).toBe(400);
    expect((await call("PUT", `/api/projects/${project.id}/category`, me.token, {})).status).toBe(400);
    expect((await put(me.token, project.id, mine.id)).status).toBe(200);
    expect((await put(me.token, project.id, null)).status).toBe(200);
    expect(await categoryOf(me.token, project.id)).toBeNull();
  });

  it("stops at the limit in each scope", async () => {
    const me = await signUp();
    await env.DB.batch(
      Array.from({ length: MAX_PROJECT_CATEGORIES }, (_, i) =>
        env.DB.prepare("INSERT INTO project_categories (id, user_id, name, position) VALUES (?1, ?2, ?3, ?4)").bind(`pcat_${crypto.randomUUID()}`, me.id, `C${i}`, i),
      ),
    );
    expect((await call("POST", "/api/project-categories", me.token, { name: "One more" })).status).toBe(409);
    const org = await createOrg(me.token);
    expect((await call("POST", "/api/project-categories", me.token, { name: "In the org", organizationId: org })).status).toBe(201);
  });

  it("keeps each scope's categories to its own projects", async () => {
    const me = await signUp();
    const outsider = await signUp();
    const org = await createOrg(me.token);
    const own = await createCategory(me.token, "Own");
    const inOrg = await createCategory(me.token, "Org", org);
    expect((await call("POST", "/api/project-categories", outsider.token, { name: "x", organizationId: org })).status).toBe(404);

    const project = await createProject(me.token, "Moves");
    expect((await put(me.token, project.id, inOrg.id)).status).toBe(404);
    expect((await put(me.token, project.id, own.id)).status).toBe(200);

    // Moved into the organization it starts without a category, and takes only the organization's.
    expect((await call("POST", `/api/projects/${project.id}/organization`, me.token, { organizationId: org })).status).toBe(200);
    expect(await categoryOf(me.token, project.id)).toBeNull();
    expect((await put(me.token, project.id, own.id)).status).toBe(404);
    expect((await put(me.token, project.id, inOrg.id)).status).toBe(200);

    // Ordering one scope leaves the other alone.
    await call("PUT", "/api/project-categories/order", me.token, { organizationId: org, ids: [own.id, inOrg.id] });
    await createCategory(me.token, "Own too");
    // Each scope's stay together, the person's own first.
    expect(await names(me.token)).toEqual(["Own", "Own too", "Org"]);

    // Out of the organization, its categories are not listed.
    await env.DB.prepare("DELETE FROM member WHERE organization_id = ? AND user_id = ?").bind(org, me.id).run();
    expect(await names(me.token)).toEqual(["Own", "Own too"]);
  });
});
