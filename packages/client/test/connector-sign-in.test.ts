import { signInPresetFor, splitCommand } from "@myrel/protocol";
import { describe, expect, it } from "vitest";
import { signInDraft, signInInput, signInProblem } from "../src/connector-sign-in";

describe("a command connector's sign-in commands", () => {
  it("splits a command line like a shell, without one", () => {
    expect(splitCommand(`firebase login "my project" it\\'s 'a b'`)).toEqual(["firebase", "login", "my project", "it's", "a b"]);
    expect(splitCommand(`echo "open`)).toBeNull();
    expect(splitCommand("   ")).toEqual([]);
  });

  it("says what is missing before the form is saved", () => {
    expect(signInProblem({ login: "", finish: "", status: "" })).toBeNull();
    expect(signInProblem({ login: "", finish: "", status: "x status" })).toBe("noLogin");
    expect(signInProblem({ login: "x login 'oops", finish: "", status: "" })).toBe("quote");
    expect(signInProblem({ login: "x login", finish: "x login CODE", status: "" })).toBe("noCode");
    expect(signInProblem({ login: "x login", finish: "x login {code}", status: "" })).toBeNull();
  });

  it("saves only the commands given", () => {
    expect(signInInput({ login: " ", finish: "", status: "" })).toBeNull();
    expect(signInInput({ login: " gcloud auth login ", finish: "", status: "gcloud auth list" })).toEqual({ login: "gcloud auth login", status: "gcloud auth list" });
    expect(signInDraft(null)).toEqual({ login: "", finish: "", status: "" });
  });

  it("offers the Firebase sign-in for firebase, also through npx", () => {
    expect(signInPresetFor("firebase", ["mcp"])?.id).toBe("firebase");
    expect(signInPresetFor("npx", ["-y", "firebase-tools@latest", "mcp"])?.id).toBe("firebase");
    expect(signInPresetFor("/usr/local/bin/gcloud", [])?.id).toBe("gcloud");
    expect(signInPresetFor("npx", ["-y", "@modelcontextprotocol/server-postgres"])).toBeNull();
  });
});
