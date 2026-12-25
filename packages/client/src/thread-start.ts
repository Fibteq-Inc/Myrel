import type { ProjectWorkspace, TaskTarget } from "@myrel/protocol";

/**
 * Where a new thread of the person looking would start right now, and why, for the project settings'
 * line that says it. `next`: the places that would take over when the computer is off, in order.
 */
export type ThreadStart =
  | { kind: "computer"; workspace: ProjectWorkspace; skipped: ProjectWorkspace[]; next: ProjectWorkspace[]; thenCloud: boolean }
  | { kind: "cloud"; why: "chosen" | "offline" | "notOwn" | "noComputer"; skipped: ProjectWorkspace[] }
  | { kind: "none"; why: "offline" | "notOwn" | "noComputer"; skipped: ProjectWorkspace[] };

/** The project's computers that are the person's own, in the order a new thread tries them (the server lists the default first). */
export function ownWorkspaces(workspaces: ProjectWorkspace[], ownRunnerIds: readonly string[]): ProjectWorkspace[] {
  return workspaces.filter((w) => ownRunnerIds.includes(w.runnerId));
}

/**
 * The same order as the server's taskPlace (apps/api/src/sandbox/backend.ts) for a thread nothing was
 * picked for: the person's own computers, the default first, then the cloud when the project allows it.
 * Another member's computer never takes the person's threads.
 */
export function threadStart(target: TaskTarget, workspaces: ProjectWorkspace[], ownRunnerIds: readonly string[]): ThreadStart {
  if (target === "cloud") return { kind: "cloud", why: "chosen", skipped: [] };
  const own = ownWorkspaces(workspaces, ownRunnerIds);
  const at = own.findIndex((w) => w.online);
  if (at >= 0) {
    return { kind: "computer", workspace: own[at]!, skipped: own.slice(0, at), next: own.slice(at + 1), thenCloud: target === "auto" };
  }
  const why = own.length > 0 ? "offline" : workspaces.length > 0 ? "notOwn" : "noComputer";
  return { kind: target === "auto" ? "cloud" : "none", why, skipped: own };
}

/** What happens when several threads work on a computer at once: ProjectSettings.worktrees and folderQueue as one choice. */
export const PARALLEL_MODES = ["copies", "queue", "together"] as const;
export type ParallelMode = (typeof PARALLEL_MODES)[number];

export function parallelMode(settings: { worktrees: boolean; folderQueue: boolean }): ParallelMode {
  return settings.worktrees ? "copies" : settings.folderQueue ? "queue" : "together";
}

export function parallelInput(mode: ParallelMode): { worktrees: boolean; folderQueue?: boolean } {
  return mode === "copies" ? { worktrees: true } : { worktrees: false, folderQueue: mode === "queue" };
}
