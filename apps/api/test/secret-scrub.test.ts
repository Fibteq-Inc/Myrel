import { describe, expect, it } from "vitest";
import { scrubbedNames, secretScrubber } from "../src/sandbox/sandbox";

describe("sandbox output", () => {
  it("hides the run's secret values", () => {
    const scrub = secretScrubber({
      FIRST: "placeholder-one-xxxx",
      SECOND: "placeholder-two-xxxx",
      SHORT: "yes",
      MYREL_FILES: JSON.stringify([{ path: "a.txt", url: "https://x.test/f?sig=1" }]),
    });
    const line = JSON.stringify({ type: "text", text: "FIRST=placeholder-one-xxxx SECOND=placeholder-two-xxxx yes" });
    expect(JSON.parse(scrub(line))).toEqual({ type: "text", text: "FIRST=[hidden] SECOND=[hidden] yes" });
    expect(secretScrubber({})("plain")).toBe("plain");
    // Of a value of several lines, each line, as output comes line by line.
    const several = secretScrubber({ KEY: "first-line-of-the-value\nsecond-line-of-the-value" });
    expect(several("got second-line-of-the-value here")).toBe("got [hidden] here");
    // The container's own filter hides the same ones, by name.
    expect(scrubbedNames({ FIRST: "placeholder-one-xxxx", SHORT: "yes", MYREL_FILES: "[".padEnd(40, "x"), GITHUB_REPOS_1: "acme/a-repository-with-a-long-name" })).toEqual(["FIRST"]);
  });
});
