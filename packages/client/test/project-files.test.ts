import type { ProjectFile } from "@myrel/protocol";
import { describe, expect, it } from "vitest";
import {
  buildFileTree,
  DOWNLOAD_TYPE,
  displayName,
  fileKind,
  filterFileTree,
  findFolder,
  folderUploadPaths,
  freePath,
  inertMediaType,
  isSvgFile,
  listZip,
  parentFolders,
  parseCsv,
  srtToVtt,
  subtitleFor,
  treeFiles,
} from "../src/project-files";

const file = (path: string, updatedAt = "2026-12-01T10:00:00.000Z", size = 10): ProjectFile => ({
  path,
  size,
  contentType: "application/octet-stream",
  updatedAt,
  updatedByKind: "user",
  updatedBy: "usr_1",
});

describe("fileKind", () => {
  it("goes by the name for media stored with a form type", () => {
    expect(fileKind("a/shot.png", "application/x-www-form-urlencoded")).toBe("image");
    expect(fileKind("clip.MP4", "application/octet-stream")).toBe("video");
    expect(fileKind("voice.m4a")).toBe("audio");
    expect(fileKind("report.pdf")).toBe("pdf");
  });
  it("tells text kinds apart", () => {
    expect(fileKind("notes/plan.md", "text/markdown; charset=utf-8")).toBe("markdown");
    expect(fileKind("data.csv", "text/csv")).toBe("csv");
    expect(fileKind("page.html", "text/html")).toBe("html");
    expect(fileKind("src/app.ts", "text/plain")).toBe("text");
    expect(fileKind("subs.srt", "application/octet-stream")).toBe("text");
    expect(fileKind("pics.zip")).toBe("archive");
    expect(fileKind("deck.pptx")).toBe("office");
    expect(fileKind("blob.bin", "application/octet-stream")).toBe("other");
  });
});

describe("blob URL types", () => {
  it("keeps the type of pictures, video and sound that open inertly in a tab", () => {
    expect(inertMediaType("a/shot.png", "application/x-www-form-urlencoded")).toBe("image/png");
    expect(inertMediaType("photo", "image/jpeg; charset=binary")).toBe("image/jpeg");
    expect(inertMediaType("clip.webm")).toBe("video/webm");
    expect(inertMediaType("voice", "audio/mpeg")).toBe("audio/mpeg");
  });
  it("gives anything that could run script the download type", () => {
    expect(inertMediaType("logo.svg", "image/svg+xml")).toBe(DOWNLOAD_TYPE);
    expect(inertMediaType("page.html", "text/html")).toBe(DOWNLOAD_TYPE);
    expect(inertMediaType("page", "application/xhtml+xml")).toBe(DOWNLOAD_TYPE);
    expect(inertMediaType("data.xml", "text/xml")).toBe(DOWNLOAD_TYPE);
    expect(inertMediaType("odd", "image/svg+xml")).toBe(DOWNLOAD_TYPE);
    expect(inertMediaType("odd", "video/x-thing+xml")).toBe(DOWNLOAD_TYPE);
    expect(inertMediaType("odd", "")).toBe(DOWNLOAD_TYPE);
  });
  it("tells SVG by its name first, then by its type", () => {
    expect(isSvgFile("logo.SVG", "application/octet-stream")).toBe(true);
    expect(isSvgFile("logo", "image/svg+xml; charset=utf-8")).toBe(true);
    expect(isSvgFile("shot.png", "image/svg+xml")).toBe(false);
    expect(isSvgFile("shot.png")).toBe(false);
  });
});

describe("buildFileTree", () => {
  const tree = buildFileTree([
    file("13-b.png"),
    file("2-a.png"),
    file("notes/deep/x.md"),
    file("notes/a.md", "2026-12-03T10:00:00.000Z", 5),
    file("uploads/m1-image.png", "2026-12-01T10:00:00.000Z"),
    file("uploads/m3-image.png", "2026-12-09T10:00:00.000Z"),
    file("uploads/m2-doc.pdf", "2026-12-05T10:00:00.000Z"),
  ]);
  it("puts folders first and sorts numbers naturally", () => {
    expect(tree.children.map((c) => c.name)).toEqual(["notes", "uploads", "2-a.png", "13-b.png"]);
    expect(findFolder(tree, "notes")!.children.map((c) => c.name)).toEqual(["deep", "a.md"]);
  });
  it("lists uploads newest first", () => {
    expect(findFolder(tree, "uploads")!.children.map((c) => c.path)).toEqual(["uploads/m3-image.png", "uploads/m2-doc.pdf", "uploads/m1-image.png"]);
  });
  it("counts files, bytes and the newest change in every folder up the way", () => {
    expect(tree.count).toBe(7);
    expect(findFolder(tree, "notes")).toMatchObject({ count: 2, size: 15, updatedAt: "2026-12-03T10:00:00.000Z" });
    expect(findFolder(tree, "notes/deep")!.count).toBe(1);
    expect(findFolder(tree, "nope")).toBeNull();
    expect(treeFiles(tree).map((f) => f.path)[0]).toBe("notes/deep/x.md");
  });
  it("filters by shown name, path and folder name", () => {
    expect(treeFiles(filterFileTree(tree, "IMAGE")!).map((f) => f.path)).toEqual(["uploads/m3-image.png", "uploads/m1-image.png"]);
    expect(filterFileTree(tree, "deep")!.children.map((c) => c.path)).toEqual(["notes"]);
    expect(filterFileTree(tree, "notes")!.children[0]).toMatchObject({ path: "notes", count: 2 });
    expect(filterFileTree(tree, "zzz")).toBeNull();
    expect(filterFileTree(tree, "  ")).toBe(tree);
  });
});

describe("paths", () => {
  it("lists parent folders", () => expect(parentFolders("a/b/c.md")).toEqual(["a", "a/b"]));
  it("shows upload names without their stamp", () => {
    expect(displayName("uploads/mx1kjp3l62aa-image.png")).toBe("image.png");
    expect(displayName("notes/2-a.png")).toBe("2-a.png");
  });
  it("finds a free name in a folder", () => {
    const taken = new Set(["notes/plan.md", "notes/plan (2).md", "x"]);
    expect(freePath(taken, "notes", "plan.md")).toBe("notes/plan (3).md");
    expect(freePath(taken, "", "x")).toBe("x (2)");
    expect(freePath(taken, "", "y.md")).toBe("y.md");
  });
});

describe("folderUploadPaths", () => {
  const place = (taken: string[], target: string, paths: string[]) => {
    const { files, skipped } = folderUploadPaths(new Set(taken), target, paths.map((path) => ({ path })));
    return { paths: files.map((f) => f.path), skipped };
  };
  it("keeps the folder's shape under the target", () => {
    expect(place([], "ekip", ["docs/a.md", "docs/x/b.md", "c.md"]).paths).toEqual(["ekip/docs/a.md", "ekip/docs/x/b.md", "ekip/c.md"]);
  });
  it("puts a folder whose name is taken next to the old one, whole", () => {
    expect(place(["v1.2/a.md", "v1.2 (2)/a.md"], "", ["v1.2/a.md", "v1.2/new.md"]).paths).toEqual(["v1.2 (3)/a.md", "v1.2 (3)/new.md"]);
  });
  it("gives loose files a free name, also among themselves", () => {
    expect(place(["a.md"], "", ["a.md", "a.md"]).paths).toEqual(["a (2).md", "a (3).md"]);
  });
  it("leaves out version control, packages and system files", () => {
    expect(place([], "", ["app/.git/HEAD", "app/node_modules/x/i.js", "app/.DS_Store", "app/.env.example"])).toEqual({ paths: ["app/.env.example"], skipped: 3 });
  });
});

describe("subtitles", () => {
  it("finds a subtitle next to a video", () => {
    expect(subtitleFor("v/clip.mp4", ["v/clip.srt", "v/clip.mp4"])).toBe("v/clip.srt");
    expect(subtitleFor("v/clip.mp4", ["v/other.vtt"])).toBeUndefined();
  });
  it("turns SubRip into WebVTT", () => {
    expect(srtToVtt("1\r\n00:00:01,000 --> 00:00:02,500\r\nHi\r\n")).toBe("WEBVTT\n\n1\n00:00:01.000 --> 00:00:02.500\nHi\n");
  });
});

describe("parseCsv", () => {
  it("handles quotes, line breaks in quotes and a limit", () => {
    const table = parseCsv('a,b\n1,"x, ""y"""\n2,"two\nlines"\n3,z\n', 3);
    expect(table.rows).toEqual([["a", "b"], ["1", 'x, "y"'], ["2", "two\nlines"]]);
    expect(table.total).toBe(4);
    expect(table.columns).toBe(2);
  });
  it("guesses tabs and semicolons", () => {
    expect(parseCsv("a\tb\n1\t2").rows).toEqual([["a", "b"], ["1", "2"]]);
    expect(parseCsv("a;b\r\n1;2").rows).toEqual([["a", "b"], ["1", "2"]]);
  });
});

/** A zip with stored (uncompressed) entries, built by hand. */
function zip(files: Record<string, string>): Uint8Array {
  const enc = new TextEncoder();
  const local: number[] = [];
  const central: number[] = [];
  const u16 = (n: number) => [n & 255, (n >> 8) & 255];
  const u32 = (n: number) => [n & 255, (n >> 8) & 255, (n >> 16) & 255, (n >>> 24) & 255];
  let count = 0;
  for (const [name, text] of Object.entries(files)) {
    const nameBytes = [...enc.encode(name)];
    const data = [...enc.encode(text)];
    const offset = local.length;
    local.push(...u32(0x04034b50), ...u16(20), ...u16(0), ...u16(0), ...u16(0), ...u16(0), ...u32(0), ...u32(data.length), ...u32(data.length), ...u16(nameBytes.length), ...u16(0), ...nameBytes, ...data);
    central.push(...u32(0x02014b50), ...u16(20), ...u16(20), ...u16(0), ...u16(0), ...u16(0), ...u16(0), ...u32(0), ...u32(data.length), ...u32(data.length), ...u16(nameBytes.length), ...u16(0), ...u16(0), ...u16(0), ...u16(0), ...u32(0), ...u32(offset), ...nameBytes);
    count++;
  }
  const end = [...u32(0x06054b50), ...u16(0), ...u16(0), ...u16(count), ...u16(count), ...u32(central.length), ...u32(local.length), ...u16(0)];
  return new Uint8Array([...local, ...central, ...end]);
}

describe("listZip", () => {
  it("lists files with their sizes and skips folders", () => {
    expect(listZip(zip({ "a.txt": "hello", "dir/": "", "dir/b.png": "12" }))).toEqual({
      entries: [{ path: "a.txt", size: 5 }, { path: "dir/b.png", size: 2 }],
      total: 2,
    });
  });
  it("gives up on bytes that are not a zip", () => expect(listZip(new TextEncoder().encode("not a zip at all, just some text here"))).toBeNull());
});
