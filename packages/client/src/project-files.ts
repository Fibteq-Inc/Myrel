import { type ProjectFile, UPLOADS_FOLDER } from "@myrel/protocol";
import { codeLanguage } from "./code-language";

/**
 * The project's shared files as people browse them on web and mobile: what kind of preview a file
 * gets, the folder tree, search, and the small parsers previews need (CSV, SubRip subtitles).
 */

export type FileKind = "image" | "pdf" | "video" | "audio" | "markdown" | "csv" | "html" | "text" | "archive" | "office" | "other";

/** Types by extension, for files stored with a type that says nothing (octet-stream, a form type). */
const TYPES: Record<string, string> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  avif: "image/avif",
  bmp: "image/bmp",
  ico: "image/x-icon",
  svg: "image/svg+xml",
  heic: "image/heic",
  pdf: "application/pdf",
  mp4: "video/mp4",
  m4v: "video/mp4",
  webm: "video/webm",
  mov: "video/quicktime",
  mp3: "audio/mpeg",
  m4a: "audio/mp4",
  aac: "audio/aac",
  wav: "audio/wav",
  ogg: "audio/ogg",
  oga: "audio/ogg",
  opus: "audio/ogg",
  flac: "audio/flac",
};

export function fileExtension(path: string): string {
  const name = path.split("/").at(-1) ?? path;
  const dot = name.lastIndexOf(".");
  return dot > 0 ? name.slice(dot + 1).toLowerCase() : "";
}

/** The media type a file's name implies, when it is a picture, a PDF, a video or a sound. */
export function mediaTypeFor(path: string): string | undefined {
  return TYPES[fileExtension(path)];
}

/** The type a download link's blob carries: opened in a tab, it is saved, never shown as a page. */
export const DOWNLOAD_TYPE = "application/octet-stream";

/** Picture types a browser shows as a plain image when the URL is opened in a tab of its own. */
const INERT_IMAGES = new Set([
  "image/png",
  "image/jpeg",
  "image/gif",
  "image/webp",
  "image/avif",
  "image/bmp",
  "image/x-icon",
  "image/vnd.microsoft.icon",
  "image/heic",
  "image/heif",
  "image/apng",
  "image/tiff",
]);

/** The media type a file is shown with: its name's first, else the type it was stored with. */
function shownType(path: string, contentType: string) {
  return mediaTypeFor(path) ?? (contentType.split(";")[0] ?? "").trim().toLowerCase();
}

/** An SVG picture: it can carry script, so it is never put behind a same-origin blob: URL. */
export function isSvgFile(path: string, contentType = ""): boolean {
  return shownType(path, contentType) === "image/svg+xml";
}

/**
 * The type a blob: URL of a file's bytes may carry when it feeds <img>, <video> or <audio>. Such a
 * URL can be opened in a tab of its own (the browser's "open image in new tab"), where it is a page
 * on the app's origin, so only types browsers show inertly keep theirs: pictures other than SVG,
 * video and sound. Anything else gets DOWNLOAD_TYPE (a picture still draws: <img> reads its bytes).
 */
export function inertMediaType(path: string, contentType = ""): string {
  const type = shownType(path, contentType);
  if (INERT_IMAGES.has(type)) return type;
  if (/^(video|audio)\/[a-z0-9.-]+$/.test(type)) return type;
  return DOWNLOAD_TYPE;
}

const OFFICE = new Set(["doc", "docx", "xls", "xlsx", "ppt", "pptx", "odt", "ods", "odp", "key", "pages", "numbers"]);
const ARCHIVE = new Set(["zip"]);

/**
 * What kind of preview a file gets. The extension decides first for media: files stored before
 * uploads were typed by their name carry a form or octet-stream type.
 */
export function fileKind(path: string, contentType = ""): FileKind {
  const ext = fileExtension(path);
  const type = (contentType.split(";")[0] ?? "").trim().toLowerCase();
  const byName = TYPES[ext];
  const media = byName ?? (/^(image|video|audio)\//.test(type) || type === "application/pdf" ? type : "");
  if (media === "application/pdf") return "pdf";
  if (media.startsWith("image/")) return "image";
  if (media.startsWith("video/")) return "video";
  if (media.startsWith("audio/")) return "audio";
  if (ext === "md" || ext === "markdown" || type === "text/markdown") return "markdown";
  if (ext === "csv" || ext === "tsv" || type === "text/csv" || type === "text/tab-separated-values") return "csv";
  if (ext === "html" || ext === "htm" || type === "text/html") return "html";
  if (ARCHIVE.has(ext) || type === "application/zip") return "archive";
  if (OFFICE.has(ext)) return "office";
  if (type.startsWith("text/") || /json|xml|javascript|typescript|yaml|toml|sql/.test(type) || codeLanguage(path)) return "text";
  if (["txt", "log", "srt", "vtt", "env", "ini", "conf", "cfg"].includes(ext)) return "text";
  return "other";
}

/** Upload names start with a time stamp so they stay unique; people only need the original name. */
export function displayName(path: string) {
  const name = path.split("/").at(-1) ?? path;
  return path.startsWith(`${UPLOADS_FOLDER}/`) ? name.replace(/^[0-9a-z]+-/, "") : name;
}

export function formatFileSize(bytes: number) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
  return `${(bytes / 1024 / 1024 / 1024).toFixed(2)} GB`;
}

export type FileFolder = {
  kind: "folder";
  name: string;
  path: string;
  children: FileTreeNode[];
  /** Files anywhere inside. */
  count: number;
  size: number;
  /** The newest change inside. */
  updatedAt: string;
};
export type FileLeaf = { kind: "file"; name: string; path: string; file: ProjectFile };
export type FileTreeNode = FileFolder | FileLeaf;

const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });

/**
 * The flat file list as a tree: folders first, then files, in natural order (2 before 13).
 * The uploads folder lists newest first, since its names are mostly alike ("image.png").
 */
export function buildFileTree(files: ProjectFile[]): FileFolder {
  const root: FileFolder = { kind: "folder", name: "", path: "", children: [], count: 0, size: 0, updatedAt: "" };
  const folders = new Map<string, FileFolder>([["", root]]);
  const folderAt = (path: string): FileFolder => {
    const found = folders.get(path);
    if (found) return found;
    const cut = path.lastIndexOf("/");
    const parent = folderAt(cut < 0 ? "" : path.slice(0, cut));
    const folder: FileFolder = { kind: "folder", name: path.slice(cut + 1), path, children: [], count: 0, size: 0, updatedAt: "" };
    parent.children.push(folder);
    folders.set(path, folder);
    return folder;
  };
  for (const file of files) {
    const cut = file.path.lastIndexOf("/");
    const folderPath = cut < 0 ? "" : file.path.slice(0, cut);
    folderAt(folderPath).children.push({ kind: "file", name: file.path.slice(cut + 1), path: file.path, file });
    // Every folder on the way up counts the file.
    for (let p = folderPath; ; p = p.includes("/") ? p.slice(0, p.lastIndexOf("/")) : "") {
      const f = folders.get(p)!;
      f.count += 1;
      f.size += file.size;
      if (file.updatedAt > f.updatedAt) f.updatedAt = file.updatedAt;
      if (p === "") break;
    }
  }
  for (const folder of folders.values()) folder.children.sort(order(folder.path === UPLOADS_FOLDER));
  return root;
}

function order(newestFirst: boolean) {
  return (a: FileTreeNode, b: FileTreeNode) => {
    if (a.kind !== b.kind) return a.kind === "folder" ? -1 : 1;
    if (newestFirst && a.kind === "file" && b.kind === "file") return b.file.updatedAt.localeCompare(a.file.updatedAt) || collator.compare(b.path, a.path);
    return collator.compare(a.name, b.name);
  };
}

/** The folders above a path, outermost first: `a/b/c.md` → `["a", "a/b"]`. */
export function parentFolders(path: string): string[] {
  const parts = path.split("/").slice(0, -1);
  return parts.map((_, i) => parts.slice(0, i + 1).join("/"));
}

export function findFolder(root: FileFolder, path: string): FileFolder | null {
  if (!path) return root;
  let folder: FileFolder | undefined = root;
  for (const part of path.split("/")) {
    folder = folder?.children.find((c): c is FileFolder => c.kind === "folder" && c.name === part);
    if (!folder) return null;
  }
  return folder;
}

const lower = (s: string) => s.toLocaleLowerCase();

/**
 * The tree cut down to what a search matches: files whose shown name or path contains the query,
 * and folders whose name does (with everything in them). Null when nothing matches.
 */
export function filterFileTree(root: FileFolder, query: string): FileFolder | null {
  const q = lower(query.trim());
  if (!q) return root;
  const walk = (folder: FileFolder): FileFolder | null => {
    if (folder.path && lower(folder.name).includes(q)) return folder;
    const children: FileTreeNode[] = [];
    for (const child of folder.children) {
      if (child.kind === "folder") {
        const kept = walk(child);
        if (kept) children.push(kept);
      } else if (lower(displayName(child.path)).includes(q) || lower(child.path).includes(q)) {
        children.push(child);
      }
    }
    if (!children.length) return null;
    const count = children.reduce((n, c) => n + (c.kind === "file" ? 1 : c.count), 0);
    const size = children.reduce((n, c) => n + (c.kind === "file" ? c.file.size : c.size), 0);
    return { ...folder, children, count, size };
  };
  return walk(root);
}

/** Every file in the tree, in the order the tree shows them. */
export function treeFiles(folder: FileFolder): ProjectFile[] {
  return folder.children.flatMap((c) => (c.kind === "file" ? [c.file] : treeFiles(c)));
}

/** The newest files, for the view shown when nothing is selected. */
export function recentFiles(files: ProjectFile[], limit = 12): ProjectFile[] {
  return [...files].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)).slice(0, limit);
}

/** A free name for a file dropped into a folder: `notes/plan.md`, then `notes/plan (2).md`. */
export function freePath(taken: ReadonlySet<string>, folder: string, name: string): string {
  const join = (n: string) => (folder ? `${folder}/${n}` : n);
  if (!taken.has(join(name))) return join(name);
  const dot = name.lastIndexOf(".");
  const [base, ext] = dot > 0 ? [name.slice(0, dot), name.slice(dot)] : [name, ""];
  for (let i = 2; ; i++) {
    const candidate = join(`${base} (${i})${ext}`);
    if (!taken.has(candidate)) return candidate;
  }
}

/** Left out of a folder upload: version control, installed packages and what operating systems leave behind. */
const NOT_UPLOADED = new Set([".git", "node_modules", "__MACOSX", ".DS_Store", "Thumbs.db", "desktop.ini"]);

/**
 * Where the files of an uploaded folder go. `items` carry their path from the picked folder down
 * (`docs/a/b.md`). A folder whose name is taken comes in next to the old one as `docs (2)`, so
 * nothing already there is replaced; loose files get a free name the same way.
 */
export function folderUploadPaths<T extends { path: string }>(
  taken: ReadonlySet<string>,
  target: string,
  items: T[],
): { files: { item: T; path: string }[]; skipped: number } {
  const used = new Set<string>();
  for (const path of taken) for (const p of [...parentFolders(path), path]) used.add(p);
  const roots = new Map<string, string>();
  const files: { item: T; path: string }[] = [];
  let skipped = 0;
  for (const item of items) {
    const segments = item.path.split("/").filter(Boolean);
    if (!segments.length || segments.some((s) => NOT_UPLOADED.has(s))) {
      skipped++;
      continue;
    }
    if (segments.length === 1) {
      const path = freePath(used, target, segments[0]!);
      used.add(path);
      files.push({ item, path });
      continue;
    }
    const [root, ...rest] = segments as [string, ...string[]];
    let to = roots.get(root);
    if (to === undefined) {
      to = freeFolder(used, target, root);
      roots.set(root, to);
      used.add(to);
    }
    files.push({ item, path: `${to}/${rest.join("/")}` });
  }
  return { files, skipped };
}

/** Like freePath, but the number goes after the whole name: a folder's dot starts no extension. */
function freeFolder(used: ReadonlySet<string>, target: string, name: string): string {
  const base = target ? `${target}/${name}` : name;
  for (let i = 1; ; i++) {
    const candidate = i === 1 ? base : `${base} (${i})`;
    if (!used.has(candidate)) return candidate;
  }
}

/** A subtitle file next to a video with the same base name (`clip.mp4` → `clip.vtt` or `clip.srt`). */
export function subtitleFor(videoPath: string, paths: Iterable<string>): string | undefined {
  const base = videoPath.replace(/\.[^./]+$/, "");
  const all = new Set(paths);
  return [`${base}.vtt`, `${base}.srt`].find((p) => all.has(p));
}

/** SubRip subtitles as WebVTT, the only format browsers take for <track>. */
export function srtToVtt(srt: string): string {
  const body = srt
    .replace(/^\uFEFF/, "")
    .replace(/\r\n?/g, "\n")
    .replace(/(\d\d:\d\d:\d\d),(\d\d\d)/g, "$1.$2");
  return body.startsWith("WEBVTT") ? body : `WEBVTT\n\n${body}`;
}

export type CsvTable = { rows: string[][]; total: number; columns: number };

/**
 * A CSV or TSV file as rows, quotes and line breaks inside quotes handled. Reads at most `limit`
 * rows; `total` counts them all.
 */
export function parseCsv(text: string, limit = 2000, delimiter = guessDelimiter(text)): CsvTable {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;
  let total = 0;
  let columns = 0;
  const endRow = () => {
    row.push(cell);
    cell = "";
    if (!(row.length === 1 && row[0] === "")) {
      total += 1;
      columns = Math.max(columns, row.length);
      if (rows.length < limit) rows.push(row);
    }
    row = [];
  };
  const src = text.replace(/^\uFEFF/, "");
  for (let i = 0; i < src.length; i++) {
    const ch = src[i]!;
    if (quoted) {
      if (ch === '"' && src[i + 1] === '"') {
        cell += '"';
        i++;
      } else if (ch === '"') quoted = false;
      else cell += ch;
    } else if (ch === '"' && cell === "") quoted = true;
    else if (ch === delimiter) {
      row.push(cell);
      cell = "";
    } else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && src[i + 1] === "\n") i++;
      endRow();
    } else cell += ch;
  }
  if (cell !== "" || row.length) endRow();
  return { rows, total, columns };
}

function guessDelimiter(text: string): string {
  const nl = text.indexOf("\n");
  const first = nl < 0 ? text.slice(0, 1000) : text.slice(0, nl);
  const counts = [",", ";", "\t"].map((d) => [d, first.split(d).length] as const);
  return counts.sort((a, b) => b[1] - a[1])[0]![0];
}

export type ZipEntry = { path: string; size: number };

/**
 * The files inside a zip, read from its central directory (no decompression): enough to show what
 * an archive holds. Null when the bytes are not a zip this can read.
 */
export function listZip(bytes: Uint8Array, limit = 500): { entries: ZipEntry[]; total: number } | null {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  // The end-of-central-directory record sits in the last 64 KB + 22 bytes.
  let end = -1;
  for (let i = bytes.length - 22; i >= Math.max(0, bytes.length - 65_557); i--) {
    if (view.getUint32(i, true) === 0x06054b50) {
      end = i;
      break;
    }
  }
  if (end < 0) return null;
  const total = view.getUint16(end + 10, true);
  let at = view.getUint32(end + 16, true);
  const decoder = new TextDecoder();
  const entries: ZipEntry[] = [];
  for (let n = 0; n < total && entries.length < limit; n++) {
    if (at + 46 > bytes.length || view.getUint32(at, true) !== 0x02014b50) return entries.length ? { entries, total } : null;
    const size = view.getUint32(at + 24, true);
    const nameLength = view.getUint16(at + 28, true);
    const extra = view.getUint16(at + 30, true);
    const comment = view.getUint16(at + 32, true);
    const path = decoder.decode(bytes.subarray(at + 46, at + 46 + nameLength));
    if (!path.endsWith("/")) entries.push({ path, size });
    at += 46 + nameLength + extra + comment;
  }
  return { entries, total: entries.length < limit ? entries.length : total };
}
