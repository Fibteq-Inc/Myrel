import {
  isValidFilePath,
  MarkMemoryInput,
  MAX_FILE_SIZE,
  MAX_TEXT_FILE_SIZE,
  MemoryName,
  MoveFileInput,
  normalizeFilePath,
  PutInstructionsInput,
  PutMemoryInput,
  PutMemoryUpkeepInput,
} from "@myrel/protocol";
import { getAgentByName } from "agents";
import type { Context } from "hono";
import { Hono } from "hono";
import { type Author, contentTypeFor, fileKey, signFileLink, uploadPath, verifyFileLink } from "../agents/knowledge";
import { createMiddleware } from "hono/factory";
import type { AppEnv } from "../middleware";
import { canStoreFile } from "../extensions";
import { repoInstructionFiles } from "../github/files";
import { UNVERIFIED_MESSAGE } from "../verification";
import { findMembership } from "./projects";

type Ctx = Context<AppEnv>;

/** Only members of the project get past this. */
const member = createMiddleware<AppEnv>(async (c, next) => {
  if (!(await findMembership(c.env, c.req.param("id")!, c.get("user").id))) return c.json({ error: "not_found" }, 404);
  await next();
});

/** Owners and admins only: changing how the project runs. */
const manager = createMiddleware<AppEnv>(async (c, next) => {
  const project = await findMembership(c.env, c.req.param("id")!, c.get("user").id);
  if (!project) return c.json({ error: "not_found" }, 404);
  if (project.role !== "owner" && project.role !== "admin") return c.json({ error: "forbidden" }, 403);
  await next();
});

/**
 * Project instructions, memory and files. Mounted at /projects next to projectRoutes,
 * whose requireUser middleware runs first; every route here also requires membership.
 */
export const knowledgeRoutes = new Hono<AppEnv>()

  // ---- Instructions ----
  .get("/:id/instructions", member, async (c) => c.json({ instructions: await (await agent(c)).getInstructions() }))
  .put("/:id/instructions", member, async (c) => {
    const input = PutInstructionsInput.safeParse(await c.req.json().catch(() => null));
    if (!input.success) return c.json({ error: "invalid_input", issues: input.error.issues }, 400);
    return c.json({ instructions: await (await agent(c)).setInstructions(input.data.text, by(c)) });
  })

  // The connected repositories' own AGENTS.md / CLAUDE.md, read-only.
  .get("/:id/repo-instructions", member, async (c) => c.json({ files: await repoInstructionFiles(c.env, c.req.param("id")!) }))

  // ---- Memory ----
  .get("/:id/memory-upkeep", member, async (c) => c.json({ upkeep: await (await agent(c)).memoryUpkeep() }))
  .put("/:id/memory-upkeep", manager, async (c) => {
    const input = PutMemoryUpkeepInput.safeParse(await c.req.json().catch(() => null));
    if (!input.success) return c.json({ error: "invalid_input", issues: input.error.issues }, 400);
    return c.json({ upkeep: await (await agent(c)).setMemoryUpkeepMode(input.data.mode) });
  })
  .post("/:id/memory-upkeep/run", manager, async (c) => {
    const result = await (await agent(c)).runMemoryUpkeep(c.get("user").id);
    if ("error" in result) return c.json({ error: result.error }, 409);
    return c.json({ thread: result.thread }, 201);
  })
  .get("/:id/memory", member, async (c) => c.json({ memory: await (await agent(c)).listMemory() }))
  .put("/:id/memory/:name", member, async (c) => {
    const name = MemoryName.safeParse(c.req.param("name"));
    const input = PutMemoryInput.safeParse(await c.req.json().catch(() => null));
    if (!name.success) return c.json({ error: "invalid_name", issues: name.error.issues }, 400);
    if (!input.success) return c.json({ error: "invalid_input", issues: input.error.issues }, 400);
    return c.json({ memory: await (await agent(c)).putMemory(name.data, input.data, by(c)) });
  })
  .put("/:id/memory/:name/mark", member, async (c) => {
    const input = MarkMemoryInput.safeParse(await c.req.json().catch(() => null));
    if (!input.success) return c.json({ error: "invalid_input", issues: input.error.issues }, 400);
    const memory = await (await agent(c)).markMemory(c.req.param("name"), input.data);
    return memory ? c.json({ memory }) : c.json({ error: "not_found" }, 404);
  })
  .delete("/:id/memory/:name", member, async (c) => {
    const deleted = await (await agent(c)).deleteMemory(c.req.param("name"));
    return deleted ? c.json({ ok: true }) : c.json({ error: "not_found" }, 404);
  })

  // ---- Files ----
  .get("/:id/files", member, async (c) => {
    const prefix = c.req.query("prefix") ?? "";
    return c.json({ files: await (await agent(c)).listFiles(prefix) });
  })
  .get("/:id/files/content", member, async (c) => {
    const path = queryPath(c);
    if (!path) return c.json({ error: "invalid_path" }, 400);
    return serve(c, c.req.param("id")!, path);
  })
  .put("/:id/files/content", member, async (c) => {
    const path = queryPath(c);
    if (!path) return c.json({ error: "invalid_path" }, 400);
    return store(c, c.req.param("id")!, path, by(c));
  })
  .delete("/:id/files/content", member, async (c) => {
    const path = queryPath(c);
    if (!path) return c.json({ error: "invalid_path" }, 400);
    const project = await agent(c);
    if (!(await project.getFile(path))) return c.json({ error: "not_found" }, 404);
    await c.env.FILES?.delete(fileKey(c.req.param("id")!, path));
    await project.forgetFile(path);
    return c.json({ ok: true });
  })
  // Renames or moves a file, or a folder with what is in it.
  .post("/:id/files/move", member, async (c) => {
    const input = MoveFileInput.safeParse(await c.req.json().catch(() => null));
    if (!input.success) return c.json({ error: "invalid_input", issues: input.error.issues }, 400);
    const from = normalizeFilePath(input.data.from);
    const to = normalizeFilePath(input.data.to);
    if (!isValidFilePath(from) || !isValidFilePath(to)) return c.json({ error: "invalid_path" }, 400);
    const result = await (await agent(c)).moveFiles(from, to);
    if ("moved" in result) return c.json({ files: result.moved });
    return c.json({ error: result.error }, result.error === "not_found" ? 404 : result.error === "exists" ? 409 : 400);
  })
  .delete("/:id/files/folder", member, async (c) => {
    const path = queryPath(c);
    if (!path) return c.json({ error: "invalid_path" }, 400);
    const deleted = await (await agent(c)).deleteFolder(path);
    return deleted ? c.json({ deleted }) : c.json({ error: "not_found" }, 404);
  })
  // A file to attach to a message: stored under uploads/ with a fresh name, then sent by path.
  .post("/:id/uploads", member, async (c) => {
    const name = c.req.query("name");
    if (!name) return c.json({ error: "missing_name" }, 400);
    const path = uploadPath(name);
    if (!isValidFilePath(path)) return c.json({ error: "invalid_name" }, 400);
    return store(c, c.req.param("id")!, path, by(c), 201);
  });

/**
 * Signed links a thread's agent gets from read_file / file_upload_url, so a harness can move binary
 * files between its working folder and the project files with curl. No session: the signature is
 * the permission, for one path, one direction and a short time. Mounted at /api/file-links.
 */
export const fileLinkRoutes = new Hono<AppEnv>()
  .get("/:projectId", async (c) => {
    // A folder link lists the folder's files, each with its own get link (a visual check's baseline).
    if (c.req.query("list") !== undefined) {
      const link = await checkLink(c, "get-folder");
      if (!link) return c.json({ error: "invalid_link" }, 403);
      const project = await getAgentByName(c.env.PROJECT_AGENT, link.projectId);
      const origin = new URL(c.req.url).origin;
      const files = (await project.listFiles(`${link.path}/`)).filter((f) => f.path.startsWith(`${link.path}/`)).slice(0, 500);
      return c.json({
        files: await Promise.all(
          files.map(async (f) => ({
            name: f.path.slice(link.path.length + 1),
            url: await signFileLink(c.env, origin, { projectId: link.projectId, path: f.path, mode: "get", by: link.by }),
          })),
        ),
      });
    }
    const link = await checkLink(c, "get");
    return link ? serve(c, link.projectId, link.path) : c.json({ error: "invalid_link" }, 403);
  })
  .put("/:projectId", async (c) => {
    // A folder link (a visual check's results) takes any file under its folder, named by `name`.
    if (c.req.query("name") !== undefined) {
      const link = await checkLink(c, "put-folder");
      const name = c.req.query("name") ?? "";
      const path = link ? `${link.path}/${name}` : null;
      if (!link || !path || name.split("/").length > 2 || name.split("/").some((p) => !p || p === "." || p === "..") || !isValidFilePath(path)) {
        return c.json({ error: "invalid_link" }, 403);
      }
      return store(c, link.projectId, path, { kind: "agent", id: link.by });
    }
    const link = await checkLink(c, "put");
    return link ? store(c, link.projectId, link.path, { kind: "agent", id: link.by }, 200, link.marked) : c.json({ error: "invalid_link" }, 403);
  });

async function checkLink(c: Ctx, mode: "get" | "put" | "put-folder" | "get-folder") {
  const projectId = c.req.param("projectId")!;
  const path = queryPath(c);
  const ok =
    path &&
    (await verifyFileLink(c.env, {
      projectId,
      path,
      mode,
      by: c.req.query("by") ?? "",
      exp: Number(c.req.query("exp")),
      marked: c.req.query("marked") || undefined,
      sig: c.req.query("sig") ?? "",
    }));
  return ok ? { projectId, path, by: c.req.query("by")!, marked: c.req.query("marked") || null } : null;
}

async function serve(c: Ctx, projectId: string, path: string) {
  const bucket = c.env.FILES;
  const project = await getAgentByName(c.env.PROJECT_AGENT, projectId);
  const file = await project.getFile(path);
  const object = file && bucket ? await bucket.get(fileKey(projectId, path)) : null;
  if (!file || !object) return c.json({ error: "not_found" }, 404);
  const name = path.split("/").at(-1)!;
  const disposition = c.req.query("download") ? "attachment" : "inline";
  return new Response(object.body, {
    headers: {
      "content-type": file.contentType,
      "content-length": String(object.size),
      "content-disposition": `${disposition}; filename*=UTF-8''${encodeURIComponent(name)}`,
      // Files are user content served from the app's origin: never let them run scripts or be sniffed.
      "content-security-policy": "sandbox; default-src 'none'; img-src 'self' data:; style-src 'unsafe-inline'",
      "x-content-type-options": "nosniff",
      "cache-control": "private, no-cache",
    },
  });
}

async function store(c: Ctx, projectId: string, path: string, author: Author, status: 200 | 201 = 200, marked: string | null = null) {
  if (!c.env.FILES) return c.json({ error: "files_not_configured" }, 501);
  const declared = Number(c.req.header("content-length") ?? 0);
  if (declared > MAX_FILE_SIZE) return c.json({ error: "too_large", maxBytes: MAX_FILE_SIZE }, 413);
  // With its length known, the file goes to R2 as it arrives: held in memory, a few large uploads at
  // once would be more than a Worker has. Without one (chunked), it is read first, up to a smaller limit.
  const whole = c.req.header("content-length") === undefined || !c.req.raw.body ? await readUpTo(c.req.raw.body, MAX_TEXT_FILE_SIZE) : null;
  if (whole === "too_large") return c.json({ error: "too_large", maxBytes: MAX_TEXT_FILE_SIZE }, 413);
  const size = whole ? whole.byteLength : declared;

  const project = await getAgentByName(c.env.PROJECT_AGENT, projectId);
  // Storage is the service's to pay for: a person stores files once they have shown the address is theirs.
  if (author.kind === "user" && !c.get("user").verified) return c.json({ error: "email_not_verified", message: UNVERIFIED_MESSAGE }, 403);
  const room = await canStoreFile(c.env, projectId, (await project.filesBytes(path)) + size);
  if (!room.ok) return c.json({ error: "limit_reached", message: room.reason }, 402);

  const sent = c.req.header("content-type")?.split(";")[0]?.trim().toLowerCase();
  // Browsers send octet-stream for unknown types, and `curl --data-binary` (an agent's upload link)
  // sends a form type for any file; the extension knows better than either.
  const contentType =
    sent && !UNTYPED.has(sent) ? (c.req.header("content-type") as string) : contentTypeFor(path, "application/octet-stream");
  const body = whole ?? c.req.raw.body!.pipeThrough(new FixedLengthStream(size));
  await c.env.FILES.put(fileKey(projectId, path), body, { httpMetadata: { contentType } });
  const file = await project.recordFile({ path, size, contentType }, author, marked);
  return c.json({ file }, status);
}

/** A body of unknown length, read whole; gives up as soon as it passes `max`. */
async function readUpTo(body: ReadableStream<Uint8Array> | null, max: number): Promise<Uint8Array | "too_large"> {
  const chunks: Uint8Array[] = [];
  let size = 0;
  if (body) {
    // Leaving the loop early cancels the rest of the body.
    for await (const chunk of body) {
      size += chunk.byteLength;
      if (size > max) return "too_large";
      chunks.push(chunk);
    }
  }
  const whole = new Uint8Array(size);
  let at = 0;
  for (const chunk of chunks) {
    whole.set(chunk, at);
    at += chunk.byteLength;
  }
  return whole;
}

/** Content types that say nothing about the file itself. */
const UNTYPED = new Set(["application/octet-stream", "application/x-www-form-urlencoded", "multipart/form-data"]);

function queryPath(c: Ctx): string | null {
  const path = normalizeFilePath(c.req.query("path") ?? "");
  return isValidFilePath(path) ? path : null;
}

function by(c: Ctx): Author {
  return { kind: "user", id: c.get("user").id };
}

function agent(c: Ctx) {
  return getAgentByName(c.env.PROJECT_AGENT, c.req.param("id")!);
}
