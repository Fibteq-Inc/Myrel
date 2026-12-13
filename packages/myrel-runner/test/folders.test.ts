import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { mkdir, mkdtemp, realpath, symlink, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import { type RunnerConfig, saveConfig } from "../src/config";
import { createDir, listDirs, shareableFolder } from "../src/folders";
import { checkPairing, type RunnerStatus, shareFromMyrel, startRunner } from "../src/runner";
import { launchdPlist, startupScript, systemdUnit, upgradeSystemdUnit } from "../src/service";

describe("listDirs", () => {
  it("lists visible folders only, sorted, with the parent", async () => {
    const root = await realpath(await mkdtemp(join(tmpdir(), "myrel-dirs-")));
    await mkdir(join(root, "beta"));
    await mkdir(join(root, "Alpha"));
    await mkdir(join(root, ".hidden"));
    await writeFile(join(root, "file.txt"), "x");
    await symlink(join(root, "beta"), join(root, "link"));
    await symlink(join(root, "file.txt"), join(root, "file-link"));

    const listing = await listDirs(root);
    expect(listing.path).toBe(root);
    expect(listing.parent).toBe(join(root, ".."));
    expect(listing.dirs.map((d) => d.name)).toEqual(["Alpha", "beta", "link"]);
    expect(listing.dirs[0]!.path).toBe(join(root, "Alpha"));
  });

  it("starts at the home folder and refuses relative paths", async () => {
    expect((await listDirs()).path).toBe(await realpath(homedir()));
    await expect(listDirs("projects")).rejects.toThrow("not a full path");
  });
});

describe("createDir", () => {
  it("makes one folder inside the one being browsed and returns its listing", async () => {
    const root = await realpath(await mkdtemp(join(tmpdir(), "myrel-mkdir-")));
    const made = await createDir(root, "  new app ");
    expect(made).toMatchObject({ path: join(root, "new app"), parent: root, dirs: [] });
    expect((await listDirs(root)).dirs.map((d) => d.name)).toEqual(["new app"]);
  });

  it("refuses paths, dot names, an existing folder and a missing parent", async () => {
    const root = await realpath(await mkdtemp(join(tmpdir(), "myrel-mkdir-")));
    await mkdir(join(root, "taken"));
    await expect(createDir(root, "a/b")).rejects.toThrow("without /");
    await expect(createDir(root, "..")).rejects.toThrow("without /");
    await expect(createDir(root, "   ")).rejects.toThrow("without /");
    await expect(createDir(root, "taken")).rejects.toThrow("already exists");
    await expect(createDir(join(root, "nope"), "x")).rejects.toThrow("does not exist");
    await expect(createDir("relative", "x")).rejects.toThrow("not a full path");
  });
});

describe("shareableFolder", () => {
  it("returns the real path of a folder", async () => {
    const root = await realpath(await mkdtemp(join(tmpdir(), "myrel-share-")));
    await mkdir(join(root, "app"));
    expect(await shareableFolder(join(root, "app", "..", "app"))).toBe(join(root, "app"));
  });

  it("refuses files, missing folders, the home folder and the root", async () => {
    const root = await realpath(await mkdtemp(join(tmpdir(), "myrel-share-")));
    await writeFile(join(root, "file.txt"), "x");
    await expect(shareableFolder(join(root, "file.txt"))).rejects.toThrow("not a folder");
    await expect(shareableFolder(join(root, "nope"))).rejects.toThrow("does not exist");
    await expect(shareableFolder(homedir())).rejects.toThrow("project folder");
    await expect(shareableFolder("/")).rejects.toThrow("project folder");
  });

  it("refuses the folders above the home folder", async () => {
    const home = await realpath(homedir());
    await expect(shareableFolder(dirname(home))).rejects.toThrow("project folder");
  });

  it("refuses folders holding keys or sign-ins, what is inside them and what contains them", async () => {
    const home = await realpath(homedir());
    for (const dir of [".ssh", ".aws", join(".config", "gcloud"), ".claude", ".codex", join("Library", "Keychains")]) {
      await mkdir(join(home, dir, "inner"), { recursive: true });
      await expect(shareableFolder(join(home, dir))).rejects.toThrow("keys or sign-ins");
      await expect(shareableFolder(join(home, dir, "inner"))).rejects.toThrow("keys or sign-ins");
    }
    await expect(shareableFolder(join(home, ".config"))).rejects.toThrow(`contains ${join(home, ".config", "gcloud")}`);
    // Through a link, too: the real path is what counts.
    const root = await realpath(await mkdtemp(join(tmpdir(), "myrel-share-")));
    await symlink(join(home, ".ssh"), join(root, "keys"));
    await expect(shareableFolder(join(root, "keys"))).rejects.toThrow("keys or sign-ins");
    // A project folder in the home folder is fine.
    await mkdir(join(home, "code", "app"), { recursive: true });
    expect(await shareableFolder(join(home, "code", "app"))).toBe(join(home, "code", "app"));
  });

  it("refuses the runner's own folder, wherever it is, and the extra folders it is given", async () => {
    const root = await realpath(await mkdtemp(join(tmpdir(), "myrel-share-")));
    await mkdir(join(root, "runner", "claude"), { recursive: true });
    await mkdir(join(root, "login"));
    process.env.MYREL_RUNNER_HOME = join(root, "runner");
    try {
      await expect(shareableFolder(join(root, "runner", "claude"))).rejects.toThrow("keys or sign-ins");
      await expect(shareableFolder(root)).rejects.toThrow("keys or sign-ins");
      expect(await shareableFolder(join(root, "login"))).toBe(join(root, "login"));
      await expect(shareableFolder(join(root, "login"), [join(root, "login")])).rejects.toThrow("keys or sign-ins");
    } finally {
      delete process.env.MYREL_RUNNER_HOME;
    }
  });
});

describe("shareFromMyrel", () => {
  it("shares a folder unless changes from Myrel are turned off on the computer", async () => {
    const root = await realpath(await mkdtemp(join(tmpdir(), "myrel-share-")));
    await mkdir(join(root, "app"));
    await mkdir(join(root, "login"));
    const config: RunnerConfig = { folders: [], access: "edit", claudeAccounts: [{ id: "work", name: "Work", dir: join(root, "login") }] };
    expect(await shareFromMyrel(config, join(root, "app"))).toBe(join(root, "app"));
    expect(await shareFromMyrel(config, join(root, "app"))).toBeUndefined();
    await expect(shareFromMyrel(config, join(root, "login"))).rejects.toThrow("keys or sign-ins");

    config.remoteSettings = false;
    config.folders = [];
    await expect(shareFromMyrel(config, join(root, "app"))).rejects.toThrow("turned off on this computer");
    expect(config.folders).toEqual([]);
  });
});

describe("service files", () => {
  const args = ["/usr/local/bin/node", "/Users/a b/.myrel-runner/bin/myrel-runner.mjs", "start"];

  it("launchd: keeps the PATH, escapes values and restarts only after a crash", () => {
    const plist = launchdPlist(args, { PATH: "/opt/homebrew/bin:/usr/bin" }, "/tmp/r&r.log");
    expect(plist).toContain("<string>/Users/a b/.myrel-runner/bin/myrel-runner.mjs</string>");
    expect(plist).toContain("<key>PATH</key><string>/opt/homebrew/bin:/usr/bin</string>");
    expect(plist).toContain("<string>/tmp/r&amp;r.log</string>");
    expect(plist).toContain("<key>SuccessfulExit</key><false/>");
  });

  it("systemd: quotes arguments and environment", () => {
    const unit = systemdUnit(args, { PATH: "/usr/bin:/home/a/100%" });
    expect(unit).toContain('ExecStart="/usr/local/bin/node" "/Users/a b/.myrel-runner/bin/myrel-runner.mjs" "start"');
    expect(unit).toContain('Environment="PATH=/usr/bin:/home/a/100%%"');
    expect(unit).toContain("Restart=on-failure");
    expect(unit).toContain("OOMPolicy=continue");
    expect(upgradeSystemdUnit(unit)).toBeNull();
  });

  it("systemd: an older unit gets OOMPolicy once", () => {
    const old = systemdUnit(args, { PATH: "/usr/bin" }).replace("OOMPolicy=continue\n", "");
    const next = upgradeSystemdUnit(old)!;
    expect(next).toContain("RestartSec=10\nOOMPolicy=continue\n");
    expect(upgradeSystemdUnit(next)).toBeNull();
  });

  it("windows: runs hidden with output in the log", () => {
    const vbs = startupScript(["C:\\node\\node.exe", "C:\\Users\\a\\bin\\r.mjs", "start"], "C:\\Users\\a\\runner.log");
    expect(vbs).toContain('""C:\\node\\node.exe"" ""C:\\Users\\a\\bin\\r.mjs"" ""start"" >> ""C:\\Users\\a\\runner.log"" 2>&1""", 0, False');
  });
});

describe("an unpaired computer", () => {
  it("is told apart from an unreachable server, and the runner stops instead of retrying", async () => {
    process.env.MYREL_RUNNER_HOME = await mkdtemp(join(tmpdir(), "myrel-unpaired-"));
    // Answers 401 to everything, the WebSocket upgrade included, like a server that removed this computer.
    const server = createServer((_req, res) => res.writeHead(401).end());
    server.on("upgrade", (_req, socket) => socket.end("HTTP/1.1 401 Unauthorized\r\n\r\n"));
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    try {
      expect(await checkPairing({ server: url, token: "art_old" })).toBe("invalid");
      expect(await checkPairing({ server: "http://127.0.0.1:9", token: "art_old" })).toBe("unknown");

      await saveConfig({ server: url, token: "art_old", folders: [], access: "edit" });
      const statuses: RunnerStatus[] = [];
      const lines: string[] = [];
      const runner = await startRunner({ log: (l) => lines.push(l), onStatus: (s) => statuses.push(s) });
      await runner.done;
      expect(statuses.at(-1)).toEqual({ state: "stopped", reason: "revoked" });
      expect(lines.join("\n")).toContain("not paired with Myrel any more");
    } finally {
      server.close();
    }
  });
});
