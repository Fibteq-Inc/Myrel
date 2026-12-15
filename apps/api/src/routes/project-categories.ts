import {
  CreateProjectCategoryInput,
  createId,
  MAX_PROJECT_CATEGORIES,
  OrderProjectCategoriesInput,
  type ProjectCategory,
  RenameProjectCategoryInput,
} from "@myrel/protocol";
import { Hono } from "hono";
import { type AppEnv, requireUser } from "../middleware";
import { orgRole } from "../orgs/access";
import { listCategories } from "../projects/categories";

/**
 * The signed-in person's own project categories (mounted at /api/project-categories). Which one a project
 * sits in is set on the project: PUT /api/projects/:id/category.
 */
export const projectCategoryRoutes = new Hono<AppEnv>()
  .use(requireUser)
  .get("/", async (c) => c.json({ categories: await listCategories(c.env, c.get("user").id) }))
  .post("/", async (c) => {
    const input = CreateProjectCategoryInput.safeParse(await c.req.json().catch(() => null));
    if (!input.success) return c.json({ error: "invalid_input", issues: input.error.issues }, 400);
    const userId = c.get("user").id;
    const organizationId = input.data.organizationId ?? null;
    if (organizationId && !(await orgRole(c.env, organizationId, userId))) {
      return c.json({ error: "not_found", message: "No such organization." }, 404);
    }
    const category: ProjectCategory = { id: createId("category"), name: input.data.name, organizationId };
    // Last in its scope; one statement, so two at once cannot pass the limit together.
    const { meta } = await c.env.DB.prepare(
      `INSERT INTO project_categories (id, user_id, organization_id, name, position, created_at)
       SELECT ?1, ?2, ?3, ?4, COALESCE(MAX(position), -1) + 1, ?5
       FROM project_categories WHERE user_id = ?2 AND organization_id IS ?3
       HAVING COUNT(*) < ?6`,
    )
      .bind(category.id, userId, organizationId, category.name, Date.now(), MAX_PROJECT_CATEGORIES)
      .run();
    if (!meta.changes) return c.json({ error: "limit_reached", message: `You can have up to ${MAX_PROJECT_CATEGORIES} categories.` }, 409);
    return c.json({ category }, 201);
  })
  // Before /:id so the word is not taken for an id.
  .put("/order", async (c) => {
    const input = OrderProjectCategoriesInput.safeParse(await c.req.json().catch(() => null));
    if (!input.success) return c.json({ error: "invalid_input", issues: input.error.issues }, 400);
    const userId = c.get("user").id;
    const organizationId = input.data.organizationId ?? null;
    const mine = (await listCategories(c.env, userId)).filter((x) => x.organizationId === organizationId).map((x) => x.id);
    const named = [...new Set(input.data.ids)].filter((id) => mine.includes(id));
    const order = [...named, ...mine.filter((id) => !named.includes(id))];
    if (order.length > 0) {
      await c.env.DB.prepare(
        `UPDATE project_categories SET position = (SELECT key FROM json_each(?1) WHERE value = project_categories.id)
         WHERE user_id = ?2 AND id IN (SELECT value FROM json_each(?1))`,
      )
        .bind(JSON.stringify(order), userId)
        .run();
    }
    return c.json({ categories: await listCategories(c.env, userId) });
  })
  .patch("/:id", async (c) => {
    const input = RenameProjectCategoryInput.safeParse(await c.req.json().catch(() => null));
    if (!input.success) return c.json({ error: "invalid_input", issues: input.error.issues }, 400);
    const category = await c.env.DB.prepare(
      "UPDATE project_categories SET name = ?1 WHERE id = ?2 AND user_id = ?3 RETURNING id, name, organization_id AS organizationId",
    )
      .bind(input.data.name, c.req.param("id"), c.get("user").id)
      .first<ProjectCategory>();
    return category ? c.json({ category }) : c.json({ error: "not_found" }, 404);
  })
  // Its projects stay, without a category (project_members.category_id is set null).
  .delete("/:id", async (c) => {
    const { meta } = await c.env.DB.prepare("DELETE FROM project_categories WHERE id = ? AND user_id = ?")
      .bind(c.req.param("id"), c.get("user").id)
      .run();
    return meta.changes ? c.body(null, 204) : c.json({ error: "not_found" }, 404);
  });
