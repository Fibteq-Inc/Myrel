import { mkdtemp, readdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { readJson, writeJson } from "../src/config";

describe("writeJson", () => {
  it("leaves a whole file when writes to one path overlap", async () => {
    const dir = await mkdtemp(join(tmpdir(), "myrel-json-"));
    const path = join(dir, "sessions.json");
    const big = (n: number) => ({ n, sessions: Array.from({ length: 2000 }, (_, i) => ({ id: `session_${n}_${i}` })) });
    for (let round = 0; round < 5; round++) {
      await Promise.all(Array.from({ length: 8 }, (_, n) => writeJson(path, big(n))));
      // One of them, complete: before, a rename could move another write's half-written file into place.
      const read = await readJson<ReturnType<typeof big>>(path);
      expect(read?.sessions).toHaveLength(2000);
    }
    // No temporary file is left behind.
    expect(await readdir(dir)).toEqual(["sessions.json"]);
  });
});
