import { describe, expect, it } from "vitest";
import { toolGroups, toolModeChange, unlocksDestructive } from "../src/connector-tools";

describe("connector tool groups", () => {
  const tools = [
    { name: "create", kind: "write" as const, mode: "ask" as const },
    { name: "list", kind: "read" as const, mode: "auto" as const },
    { name: "held" },
    { name: "update", kind: "write" as const, mode: "auto" as const },
    { name: "delete", kind: "destructive" as const, mode: "off" as const },
  ];

  it("groups tools with a mode by kind, read first, and says when a group's tools differ", () => {
    expect(toolGroups(tools).map((g) => [g.kind, g.tools.map((t) => t.name), g.mode])).toEqual([
      ["read", ["list"], "auto"],
      ["write", ["create", "update"], "mixed"],
      ["destructive", ["delete"], "off"],
    ]);
    expect(toolGroups([{ name: "x" }])).toEqual([]);
  });

  it("changes only the tools whose mode differs, and spots a destructive tool made automatic", () => {
    expect(toolModeChange(tools.slice(0, 4), "auto")).toEqual({ create: "auto" });
    expect(unlocksDestructive(tools, "auto")).toBe(true);
    expect(unlocksDestructive(tools, "ask")).toBe(false);
    expect(unlocksDestructive([tools[4]!, { ...tools[4]!, mode: "auto" as const }].slice(1), "auto")).toBe(false);
  });
});
