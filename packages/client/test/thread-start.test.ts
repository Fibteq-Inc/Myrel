import type { ProjectWorkspace } from "@myrel/protocol";
import { describe, expect, it } from "vitest";
import { parallelInput, parallelMode, PARALLEL_MODES, threadStart } from "../src/thread-start";

const computer = (runnerId: string, online: boolean, isDefault = false) =>
  ({ projectId: "p", runnerId, runnerName: runnerId, path: "/x", folders: [], cli: "claude", online, isDefault }) as unknown as ProjectWorkspace;

const names = (list: ProjectWorkspace[]) => list.map((w) => w.runnerName);

describe("threadStart", () => {
  const server = computer("server", true, true);
  const laptop = computer("laptop", true);
  const off = (w: ProjectWorkspace) => ({ ...w, online: false });
  const mine = ["server", "laptop"];

  it("takes the person's first computer that is on, and says what follows it", () => {
    const start = threadStart("auto", [server, laptop], mine);
    expect(start).toMatchObject({ kind: "computer", workspace: server, thenCloud: true });
    expect(start.kind === "computer" && names(start.next)).toEqual(["laptop"]);
  });

  it("moves on to the next computer, then to the cloud", () => {
    const second = threadStart("auto", [off(server), laptop], mine);
    expect(second).toMatchObject({ kind: "computer", workspace: laptop });
    expect(names(second.skipped)).toEqual(["server"]);
    const cloud = threadStart("auto", [off(server), off(laptop)], mine);
    expect(cloud).toMatchObject({ kind: "cloud", why: "offline" });
    expect(names(cloud.skipped)).toEqual(["server", "laptop"]);
  });

  it("starts nowhere when only computers may run it and none is on", () => {
    expect(threadStart("local", [server, laptop], mine)).toMatchObject({ kind: "computer", thenCloud: false });
    expect(threadStart("local", [off(server)], mine)).toMatchObject({ kind: "none", why: "offline" });
    expect(threadStart("local", [], [])).toMatchObject({ kind: "none", why: "noComputer" });
  });

  it("never uses another member's computer", () => {
    expect(threadStart("auto", [server, laptop], ["laptop"])).toMatchObject({ kind: "computer", workspace: laptop, skipped: [] });
    expect(threadStart("auto", [server], [])).toMatchObject({ kind: "cloud", why: "notOwn" });
    expect(threadStart("local", [server], [])).toMatchObject({ kind: "none", why: "notOwn" });
  });

  it("goes to the cloud when the project always does", () => {
    expect(threadStart("cloud", [server], mine)).toMatchObject({ kind: "cloud", why: "chosen" });
  });
});

describe("parallelMode", () => {
  it("reads back every choice it saves", () => {
    const before = { worktrees: true, folderQueue: true };
    for (const mode of PARALLEL_MODES) expect(parallelMode({ ...before, ...parallelInput(mode) })).toBe(mode);
  });
});
