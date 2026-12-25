import {
  ApiError,
  buildFileTree,
  displayName,
  DOWNLOAD_TYPE,
  type FileFolder,
  fileKind,
  type FileTreeNode,
  filterFileTree,
  findFolder,
  folderUploadPaths,
  formatFileSize,
  parentFolders,
  recentFiles,
  treeFiles,
} from "@myrel/client";
import { useI18n, useT } from "@myrel/i18n/react";
import { MAX_FILE_SIZE, MAX_FOLDER_UPLOAD, type ProjectFile, UPLOADS_FOLDER } from "@myrel/protocol";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  ChevronRight,
  ChevronsDownUp,
  Clock,
  Copy,
  Download,
  Folder,
  FolderInput,
  FolderOpen,
  FolderUp,
  LoaderCircle,
  MoreHorizontal,
  Pencil,
  Search,
  Trash2,
  Upload,
  X,
} from "lucide-react";
import { type DragEvent, type KeyboardEvent, type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api, filesQuery } from "../lib/api";
import { droppedFiles, type PickedFile, pickedFiles } from "../lib/dropped-files";
import { Button, cn, errorMessage, GhostButton, IconButton, Input, useRelativeTime } from "../lib/ui";
import { FileIcon } from "./file-previews/file-icon";
import { useMediaUrl } from "./file-previews/views";
import { FilePreview } from "./files";
import { useConfirm } from "./ui/confirm";
import { Menu, MenuItem, MenuSeparator } from "./ui/menu";

/** Where the tree's open folders and width are kept on this device. */
const OPEN_KEY = (projectId: string) => `myrel.files.open.${projectId}`;
const WIDTH_KEY = "myrel.files.width";
const MIN_WIDTH = 220;
const MAX_WIDTH = 560;
/** Pictures larger than this get an icon in the folder grid, not a thumbnail (it would download them whole). */
const THUMB_LIMIT = 4 * 1024 * 1024;
/** Files uploaded side by side, and the rows shown for those still on their way. */
const UPLOADS_AT_ONCE = 4;
const UPLOAD_ROWS = 5;
/** What a row being dragged inside the tree carries. */
const DRAG_TYPE = "application/x-myrel-file";

type Selection = { kind: "file"; path: string } | { kind: "folder"; path: string } | null;

function useWide() {
  const [query] = useState(() => window.matchMedia?.("(min-width: 1024px)") ?? null);
  const [wide, setWide] = useState(() => query?.matches ?? true);
  useEffect(() => {
    if (!query) return;
    const on = () => setWide(query.matches);
    query.addEventListener("change", on);
    return () => query.removeEventListener("change", on);
  }, [query]);
  return wide;
}

function readOpen(projectId: string): Set<string> {
  try {
    const saved = JSON.parse(localStorage.getItem(OPEN_KEY(projectId)) ?? "null");
    return new Set(Array.isArray(saved) ? saved.filter((p) => typeof p === "string") : []);
  } catch {
    return new Set();
  }
}

/**
 * The project's shared files: a tree on the left (search, folders that open and close, keyboard,
 * drag and drop to upload or move) and on the right the open file's preview, the selected folder's
 * contents, or the latest changes. On narrow screens the tree fills the pane and a file opens over it.
 * `file` is the open file's path (the URL's `item`); folders are chosen locally.
 */
export function ProjectFiles({ projectId, file, onOpen }: { projectId: string; file?: string; onOpen: (file?: string) => void }) {
  const t = useT();
  const wide = useWide();
  const confirm = useConfirm();
  const queryClient = useQueryClient();
  const { data: files = [], isPending } = useQuery(filesQuery(projectId));
  const [query, setQuery] = useState("");
  const [folder, setFolder] = useState<string | null>(null);
  const [open, setOpen] = useState(() => readOpen(projectId));
  const [width, setWidth] = useState(() => Number(localStorage.getItem(WIDTH_KEY)) || 300);
  const [error, setError] = useState<string | null>(null);
  const [uploading, setUploading] = useState<string[]>([]);
  const [dialog, setDialog] = useState<{ mode: "rename" | "move"; path: string; isFolder: boolean } | null>(null);
  const search = useRef<HTMLInputElement>(null);
  const picker = useRef<HTMLInputElement>(null);
  const folderPicker = useRef<HTMLInputElement>(null);
  const uploadTarget = useRef("");

  const tree = useMemo(() => buildFileTree(files), [files]);
  const shown = useMemo(() => filterFileTree(tree, query), [tree, query]);
  const byPath = useMemo(() => new Map(files.map((f) => [f.path, f])), [files]);
  const selected: Selection = file ? { kind: "file", path: file } : folder !== null ? { kind: "folder", path: folder } : null;
  // A folder that went away (deleted, moved) is no longer selected.
  const selectedFolder = folder !== null ? findFolder(tree, folder) : null;
  useEffect(() => {
    if (folder !== null && !isPending && !selectedFolder) setFolder(null);
  }, [folder, isPending, selectedFolder]);

  const refresh = () => queryClient.invalidateQueries({ queryKey: filesQuery(projectId).queryKey });
  /** Changes which folders are open, from the latest state, and keeps it on this device. */
  const updateOpen = (change: (next: Set<string>) => void) =>
    setOpen((prev) => {
      const next = new Set(prev);
      change(next);
      try {
        localStorage.setItem(OPEN_KEY(projectId), JSON.stringify([...next]));
      } catch {
        // Storage full or off: the tree still works, it just forgets.
      }
      return next;
    });
  const toggle = (path: string, to?: boolean) =>
    updateOpen((next) => {
      if (to ?? !next.has(path)) next.add(path);
      else next.delete(path);
    });
  /** Opens a folder and every folder above it. */
  const reveal = (folder: string) =>
    updateOpen((next) => {
      for (const p of parentFolders(`${folder}/x`)) next.add(p);
    });

  // A file opened from a link (a chat attachment) shows in the tree with its folders open.
  useEffect(() => {
    if (file?.includes("/")) reveal(file.slice(0, file.lastIndexOf("/")));
    // Only when the open file changes, not each time a folder is closed.
  }, [file]);

  const openFile = (path: string) => {
    setFolder(null);
    onOpen(path);
  };
  /** Shows a folder: open in the tree and, on wide screens, its contents on the right. */
  const openFolder = (path: string) => {
    reveal(path);
    if (wide) setFolder(path);
    if (file) onOpen();
  };
  /** A folder row clicked (or Enter): a closed or unselected folder is shown, the shown one closes. */
  const clickFolder = (path: string) => {
    if (!wide) return toggle(path);
    if (folder === path && open.has(path)) return toggle(path, false);
    openFolder(path);
  };

  /** The folder an upload goes to: the selected one, else the open file's, else the top. */
  const currentFolder = folder ?? (file?.includes("/") ? file.slice(0, file.lastIndexOf("/")) : "");

  /** Uploads files, or folders with everything in them, into `target`; nothing already there is replaced. */
  async function upload(picked: PickedFile[], target: string) {
    setError(null);
    const { files: placed, skipped } = folderUploadPaths(new Set(files.map((f) => f.path)), target, picked);
    if (placed.length > MAX_FOLDER_UPLOAD) {
      return setError(t("files.tooMany", { count: String(placed.length), max: String(MAX_FOLDER_UPLOAD) }));
    }
    const tooBig = placed.filter(({ item }) => item.file.size > MAX_FILE_SIZE);
    const notes: string[] = [];
    if (tooBig.length === 1) notes.push(t("files.tooLarge", { name: tooBig[0]!.item.file.name, max: formatFileSize(MAX_FILE_SIZE) }));
    if (tooBig.length > 1) notes.push(t("files.tooLargeMany", { count: String(tooBig.length), max: formatFileSize(MAX_FILE_SIZE) }));
    if (skipped) notes.push(t("files.leftOut", { count: String(skipped) }));
    const ok = placed.filter(({ item }) => item.file.size <= MAX_FILE_SIZE);
    const waiting = ok.map(({ path }) => path);
    setUploading((u) => [...u, ...waiting]);
    if (target) reveal(target);
    const queue = [...ok];
    let failed = 0;
    let why = "";
    let full = false;
    const work = async () => {
      for (let next = queue.shift(); next; next = queue.shift()) {
        const { item, path } = next;
        try {
          await api.putFile(projectId, path, item.file);
        } catch (err) {
          failed++;
          why = errorMessage(err, t);
          // Out of storage, or not allowed to upload: the rest would be refused too.
          if (err instanceof ApiError && (err.status === 402 || err.status === 403)) {
            full = true;
            failed += queue.length;
            queue.length = 0;
          }
        } finally {
          setUploading((u) => u.filter((p) => p !== path));
        }
      }
    };
    await Promise.all(Array.from({ length: UPLOADS_AT_ONCE }, work));
    if (full) setUploading((u) => u.filter((p) => !waiting.includes(p)));
    if (failed) notes.unshift(ok.length === 1 ? why : t("files.uploadFailed", { failed: String(failed), count: String(ok.length), reason: why }));
    if (notes.length) setError(notes.join(" "));
    await refresh();
    if (ok.length === 1 && !failed) openFile(ok[0]!.path);
  }

  async function remove(path: string, isFolder: boolean) {
    const count = isFolder ? (findFolder(tree, path)?.count ?? 0) : 1;
    const ok = await confirm({
      title: isFolder ? t("files.deleteFolderConfirm", { path, count: String(count) }) : t("knowledge.deleteFileConfirm", { path }),
      action: t("knowledge.delete"),
      danger: true,
    });
    if (!ok) return;
    try {
      if (isFolder) await api.deleteFolder(projectId, path);
      else await api.deleteFile(projectId, path);
      if (file && (file === path || file.startsWith(`${path}/`))) onOpen();
      if (folder !== null && (folder === path || folder.startsWith(`${path}/`))) setFolder(null);
      await refresh();
    } catch (err) {
      setError(errorMessage(err, t));
    }
  }

  /** Moves or renames; says why when the server refuses (the dialog shows it), null when done. */
  async function move(from: string, to: string): Promise<string | null> {
    setError(null);
    try {
      await api.moveFile(projectId, from, to);
      // What was open follows the move.
      if (file && (file === from || file.startsWith(`${from}/`))) onOpen(to + file.slice(from.length));
      if (folder !== null && (folder === from || folder.startsWith(`${from}/`))) setFolder(to + folder.slice(from.length));
      updateOpen((next) => {
        for (const p of [...next])
          if (p === from || p.startsWith(`${from}/`)) {
            next.delete(p);
            next.add(to + p.slice(from.length));
          }
        for (const p of parentFolders(to)) next.add(p);
      });
      await refresh();
      return null;
    } catch (err) {
      const code = err instanceof ApiError && typeof err.body === "object" && err.body && "error" in err.body ? err.body.error : null;
      return code === "exists"
        ? t("files.moveExists", { path: to })
        : code === "into_itself"
          ? t("files.moveIntoItself")
          : code === "not_found"
            ? t("files.moveGone")
            : errorMessage(err, t);
    }
  }

  async function download(path: string) {
    try {
      const blob = await queryClient.fetchQuery({ queryKey: ["projects", projectId, "file", path], queryFn: () => api.getFile(projectId, path), staleTime: 5_000 });
      // Typed so the URL only ever saves the bytes, whatever the file is (see useDownloadUrl).
      const url = URL.createObjectURL(new Blob([blob], { type: DOWNLOAD_TYPE }));
      const a = Object.assign(document.createElement("a"), { href: url, download: displayName(path) });
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 10_000);
    } catch (err) {
      setError(errorMessage(err, t));
    }
  }

  const pickInto = (target: string, what: "files" | "folder") => {
    uploadTarget.current = target;
    (what === "folder" ? folderPicker : picker).current?.click();
  };
  const actions = (path: string, isFolder: boolean): RowActions => ({
    download: isFolder ? undefined : () => void download(path),
    copyPath: () => void navigator.clipboard?.writeText(isFolder ? `${path}/` : path).catch(() => undefined),
    upload: isFolder ? () => pickInto(path, "files") : undefined,
    uploadFolder: isFolder ? () => pickInto(path, "folder") : undefined,
    rename: () => setDialog({ mode: "rename", path, isFolder }),
    move: () => setDialog({ mode: "move", path, isFolder }),
    remove: () => remove(path, isFolder),
  });

  // "/" goes to the search, as in the rest of the app's lists.
  useEffect(() => {
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.key !== "/" || e.ctrlKey || e.metaKey || e.altKey) return;
      const el = e.target as HTMLElement | null;
      if (el?.closest("input, textarea, select, [contenteditable=true]") || document.querySelector("dialog[open]")) return;
      e.preventDefault();
      search.current?.focus();
    };
    addEventListener("keydown", onKey);
    return () => removeEventListener("keydown", onKey);
  }, []);

  // Previous / next file in the open file's folder.
  const step = useCallback(
    (dir: 1 | -1) => {
      if (!file) return;
      const parent = findFolder(tree, file.includes("/") ? file.slice(0, file.lastIndexOf("/")) : "");
      const siblings = parent?.children.filter((c) => c.kind === "file") ?? [];
      const i = siblings.findIndex((c) => c.path === file);
      if (i < 0 || siblings.length < 2) return;
      onOpen(siblings[(i + dir + siblings.length) % siblings.length]!.path);
    },
    [file, tree, onOpen],
  );

  const total = tree.count;
  const showTree = wide || !file;
  const preview = file ? (
    <FilePreview
      key={file}
      projectId={projectId}
      path={file}
      file={byPath.get(file)}
      onClose={() => onOpen()}
      onStep={step}
      onFolder={(p) => openFolder(p)}
      siblings={files.map((f) => f.path)}
      actions={<RowMenu label={t("files.more")} actions={{ ...actions(file, false), download: undefined }} />}
    />
  ) : null;

  return (
    <div className="flex min-h-0 flex-1">
      {showTree && (
        <aside
          className={cn("relative flex min-h-0 flex-col border-line bg-panel", wide ? "flex-none border-r" : "flex-1")}
          style={wide ? { width } : undefined}
        >
          <div className="flex flex-none items-center gap-1.5 p-2.5">
            <label className="flex h-8 min-w-0 flex-1 items-center gap-2 rounded-lg border border-edge bg-field px-2.5 text-subtle focus-within:border-accent">
              <Search size={14} aria-hidden="true" className="flex-none" />
              <input
                ref={search}
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                onKeyDown={(e) => {
                  // Handled here, so the desktop app does not also take Esc (leaving full screen).
                  if (e.key !== "Escape" || !query) return;
                  e.preventDefault();
                  setQuery("");
                }}
                placeholder={t("files.search")}
                aria-label={t("files.search")}
                className="min-w-0 flex-1 bg-transparent text-[13px] text-fg outline-none placeholder:text-subtle"
              />
              {query ? (
                <button type="button" onClick={() => setQuery("")} aria-label={t("files.clearSearch")} className="flex-none rounded p-0.5 hover:text-fg">
                  <X size={13} />
                </button>
              ) : (
                <kbd className="hidden flex-none rounded border border-edge px-1 font-mono text-[10.5px] sm:inline">/</kbd>
              )}
            </label>
            <Menu
              label={currentFolder ? t("files.uploadTo", { folder: currentFolder }) : t("knowledge.upload")}
              align="end"
              className="inline-flex size-8 flex-none items-center justify-center rounded-lg border border-edge text-muted hover:bg-hover hover:text-fg"
              trigger={<Upload size={15} aria-hidden="true" />}
            >
              {(close) => (
                <>
                  <MenuItem icon={<Upload size={15} />} onSelect={() => (close(), pickInto(currentFolder, "files"))}>
                    {t("files.uploadFiles")}
                  </MenuItem>
                  <MenuItem icon={<FolderUp size={15} />} onSelect={() => (close(), pickInto(currentFolder, "folder"))}>
                    {t("files.uploadFolder")}
                  </MenuItem>
                </>
              )}
            </Menu>
            <IconButton type="button" onClick={() => updateOpen((next) => next.clear())} aria-label={t("files.collapseAll")} title={t("files.collapseAll")} className="size-8">
              <ChevronsDownUp size={15} />
            </IconButton>
            <input
              ref={picker}
              type="file"
              multiple
              hidden
              onChange={(e) => {
                const picked = pickedFiles(e.target.files ?? []);
                e.target.value = "";
                if (picked.length) void upload(picked, uploadTarget.current);
              }}
            />
            <input
              ref={(el) => {
                folderPicker.current = el;
                // Not in React's types: lets the picker choose a whole folder.
                el?.setAttribute("webkitdirectory", "");
              }}
              type="file"
              multiple
              hidden
              onChange={(e) => {
                const picked = pickedFiles(e.target.files ?? []);
                e.target.value = "";
                if (picked.length) void upload(picked, uploadTarget.current);
              }}
            />
          </div>
          {error && (
            <p role="alert" className="mx-2.5 mb-2 flex items-start gap-2 rounded-lg border border-bad-line bg-bad-soft px-2.5 py-1.5 text-xs text-bad">
              <span className="min-w-0 flex-1">{error}</span>
              <button type="button" onClick={() => setError(null)} aria-label={t("common.close")} className="flex-none">
                <X size={12} />
              </button>
            </p>
          )}
          <FileTree
            projectId={projectId}
            root={shown}
            searching={!!query.trim()}
            query={query.trim()}
            open={open}
            selected={selected}
            uploading={uploading}
            empty={!isPending && files.length === 0}
            onToggle={toggle}
            onFile={openFile}
            onFolder={clickFolder}
            onUpload={upload}
            onMove={move}
            onError={setError}
            actions={actions}
          />
          <div className="flex flex-none items-center gap-2 border-t border-line px-3 py-2 text-[11.5px] text-subtle">
            {t("files.total", { count: String(total), size: formatFileSize(tree.size) })}
          </div>
          {wide && <ResizeHandle width={width} onWidth={setWidth} />}
        </aside>
      )}
      {wide ? (
        <section className="flex min-w-0 flex-1 flex-col bg-sunken">
          {preview ??
            (selectedFolder ? (
              <FolderView
                projectId={projectId}
                folder={selectedFolder}
                onFile={openFile}
                onFolder={openFolder}
                onClose={() => setFolder(null)}
                menu={<RowMenu label={t("files.more")} actions={actions(selectedFolder.path, true)} />}
              />
            ) : (
              <RecentView projectId={projectId} files={files} empty={!isPending && files.length === 0} onFile={openFile} />
            ))}
        </section>
      ) : (
        file && <section className="flex min-w-0 flex-1 flex-col bg-sunken">{preview}</section>
      )}
      {dialog && (
        <PathDialog
          {...dialog}
          folders={collectFolders(tree)}
          onClose={() => setDialog(null)}
          onSubmit={async (to) => {
            const why = to === dialog.path ? null : await move(dialog.path, to);
            if (!why) setDialog(null);
            return why;
          }}
        />
      )}
    </div>
  );
}

type RowActions = {
  download?: () => void;
  copyPath: () => void;
  upload?: () => void;
  uploadFolder?: () => void;
  rename: () => void;
  move: () => void;
  remove: () => Promise<void>;
};

/** The ⋯ menu of a row or of the preview's header. */
function RowMenu({ label, actions, className = "" }: { label: string; actions: RowActions; className?: string }) {
  const t = useT();
  return (
    <Menu
      label={label}
      align="end"
      className={cn("inline-flex size-9 items-center justify-center rounded-lg text-muted hover:bg-hover hover:text-fg", className)}
      trigger={<MoreHorizontal size={16} aria-hidden="true" />}
    >
      {(close) => {
        const run = (fn: () => void) => () => {
          close();
          fn();
        };
        return (
          <>
            {actions.download && (
              <MenuItem icon={<Download size={15} />} onSelect={run(actions.download)}>
                {t("files.download")}
              </MenuItem>
            )}
            {actions.upload && (
              <MenuItem icon={<Upload size={15} />} onSelect={run(actions.upload)}>
                {t("files.uploadHere")}
              </MenuItem>
            )}
            {actions.uploadFolder && (
              <MenuItem icon={<FolderUp size={15} />} onSelect={run(actions.uploadFolder)}>
                {t("files.uploadFolderHere")}
              </MenuItem>
            )}
            <MenuItem icon={<Copy size={15} />} onSelect={run(actions.copyPath)}>
              {t("files.copyPath")}
            </MenuItem>
            <MenuSeparator />
            <MenuItem icon={<Pencil size={15} />} onSelect={run(actions.rename)}>
              {t("files.rename")}
            </MenuItem>
            <MenuItem icon={<FolderInput size={15} />} onSelect={run(actions.move)}>
              {t("files.move")}
            </MenuItem>
            <MenuSeparator />
            <MenuItem icon={<Trash2 size={15} />} onSelect={run(() => void actions.remove())} className="text-bad hover:text-bad">
              {t("knowledge.delete")}
            </MenuItem>
          </>
        );
      }}
    </Menu>
  );
}

type Row = { node: FileTreeNode; depth: number };

function flatten(root: FileFolder, open: Set<string>, all: boolean): Row[] {
  const rows: Row[] = [];
  const walk = (folder: FileFolder, depth: number) => {
    for (const node of folder.children) {
      rows.push({ node, depth });
      if (node.kind === "folder" && (all || open.has(node.path))) walk(node, depth + 1);
    }
  };
  walk(root, 0);
  return rows;
}

const parentOf = (path: string) => (path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : "");

/**
 * The folder tree as a WAI-ARIA tree: ↑ ↓ move, → opens or goes in, ← closes or goes up, Enter opens,
 * Delete deletes. Files dropped from the computer upload into the folder under the pointer; rows
 * dragged onto a folder move there.
 */
function FileTree({
  projectId,
  root,
  searching,
  query,
  open,
  selected,
  uploading,
  empty,
  onToggle,
  onFile,
  onFolder,
  onUpload,
  onMove,
  onError,
  actions,
}: {
  projectId: string;
  root: FileFolder | null;
  searching: boolean;
  query: string;
  open: Set<string>;
  selected: Selection;
  uploading: string[];
  empty: boolean;
  onToggle: (path: string, to?: boolean) => void;
  onFile: (path: string) => void;
  onFolder: (path: string) => void;
  onUpload: (files: PickedFile[], folder: string) => Promise<void>;
  onMove: (from: string, to: string) => Promise<string | null>;
  onError: (message: string) => void;
  actions: (path: string, isFolder: boolean) => RowActions;
}) {
  const t = useT();
  const { locale } = useI18n();
  const rows = useMemo(() => (root ? flatten(root, open, searching) : []), [root, open, searching]);
  const [focused, setFocused] = useState<string | null>(null);
  const [dropTarget, setDropTarget] = useState<string | null>(null);
  const list = useRef<HTMLDivElement>(null);
  const when = useMemo(() => new Intl.DateTimeFormat(locale, { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }), [locale]);

  // The selected row scrolls into view, so a file opened from a link is found in the tree.
  const selectedPath = selected?.path;
  useEffect(() => {
    if (!selectedPath) return;
    list.current?.querySelector(`[data-path="${CSS.escape(selectedPath)}"]`)?.scrollIntoView({ block: "nearest" });
  }, [selectedPath, rows.length]);

  const focusRow = (path: string) => {
    setFocused(path);
    requestAnimationFrame(() => (list.current?.querySelector(`[data-path="${CSS.escape(path)}"]`) as HTMLElement | null)?.focus());
  };

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const i = rows.findIndex((r) => r.node.path === focused);
    const row = rows[i];
    const go = (j: number) => rows[j] && focusRow(rows[j]!.node.path);
    switch (e.key) {
      case "ArrowDown":
        go(i < 0 ? 0 : i + 1);
        break;
      case "ArrowUp":
        go(i < 0 ? 0 : i - 1);
        break;
      case "Home":
        go(0);
        break;
      case "End":
        go(rows.length - 1);
        break;
      case "ArrowRight":
        if (row?.node.kind === "folder") {
          if (!open.has(row.node.path) && !searching) onToggle(row.node.path, true);
          else go(i + 1);
        }
        break;
      case "ArrowLeft":
        if (row?.node.kind === "folder" && open.has(row.node.path) && !searching) onToggle(row.node.path, false);
        else if (row && parentOf(row.node.path)) focusRow(parentOf(row.node.path));
        break;
      case "Enter":
      case " ":
        if (!row) return;
        if (row.node.kind === "folder") onFolder(row.node.path);
        else onFile(row.node.path);
        break;
      case "Delete":
        if (!row) return;
        // Focus stays in the tree: on the row if it is kept, else on the one that took its place.
        void actions(row.node.path, row.node.kind === "folder")
          .remove()
          .then(() =>
            requestAnimationFrame(() => {
              const items = list.current?.querySelectorAll<HTMLElement>("[role=treeitem]");
              if (!items?.length) return;
              const kept = [...items].find((el) => el.dataset.path === row.node.path);
              (kept ?? items[Math.min(i, items.length - 1)])?.focus();
            }),
          );
        break;
      default:
        return;
    }
    e.preventDefault();
  };

  const dropFolderOf = (e: DragEvent) => {
    const el = (e.target as HTMLElement).closest<HTMLElement>("[data-path]");
    if (!el) return "";
    return el.dataset.kind === "folder" ? el.dataset.path! : parentOf(el.dataset.path!);
  };
  const onDragOver = (e: DragEvent<HTMLDivElement>) => {
    const types = [...e.dataTransfer.types];
    if (!types.includes("Files") && !types.includes(DRAG_TYPE)) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = types.includes("Files") ? "copy" : "move";
    setDropTarget(dropFolderOf(e));
  };
  const onDrop = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    const target = dropFolderOf(e);
    setDropTarget(null);
    const moved = e.dataTransfer.getData(DRAG_TYPE);
    if (moved) {
      const to = target ? `${target}/${moved.split("/").at(-1)}` : moved.split("/").at(-1)!;
      if (to !== moved && !target.startsWith(`${moved}/`) && target !== moved) void onMove(moved, to).then((why) => why && onError(why));
      return;
    }
    void droppedFiles(e.dataTransfer).then(
      (picked) => {
        if (picked.length) void onUpload(picked, target);
      },
      () => onError(t("files.dropFailed")),
    );
  };

  const tabStop = focused && rows.some((r) => r.node.path === focused) ? focused : (selected?.path ?? rows[0]?.node.path);

  return (
    <div
      ref={list}
      role="tree"
      aria-label={t("files.treeLabel")}
      onKeyDown={onKeyDown}
      onDragOver={onDragOver}
      onDragLeave={(e) => !e.currentTarget.contains(e.relatedTarget as Node) && setDropTarget(null)}
      onDrop={onDrop}
      className={cn("relative min-h-0 flex-1 overflow-y-auto px-1.5 pb-3 text-[13px]", dropTarget === "" && "bg-accent-soft/40 outline-2 -outline-offset-2 outline-dashed outline-accent")}
    >
      {empty && <p className="px-3 py-10 text-center text-[13px] text-subtle">{t("files.emptyTree")}</p>}
      {!empty && !root && <p className="px-3 py-8 text-center text-[13px] text-subtle">{t("files.noMatch", { query })}</p>}
      {uploading.length > 0 && (
        <ul className="mb-1">
          {uploading.slice(0, UPLOAD_ROWS).map((path) => (
            <li key={path} className="flex h-7 items-center gap-2 px-2 text-subtle">
              <LoaderCircle size={14} className="flex-none animate-spin" aria-hidden="true" />
              <span className="truncate">{path}</span>
            </li>
          ))}
          {uploading.length > UPLOAD_ROWS && <li className="px-2 pl-7.5 text-subtle">{t("files.uploadingMore", { count: String(uploading.length - UPLOAD_ROWS) })}</li>}
        </ul>
      )}
      {rows.map(({ node, depth }) => {
        const isFolder = node.kind === "folder";
        const isOpen = isFolder && (searching || open.has(node.path));
        const isSelected = selected?.path === node.path && selected.kind === node.kind;
        const meta = isFolder
          ? String(node.count)
          : parentOf(node.path) === UPLOADS_FOLDER
            ? when.format(new Date(node.file.updatedAt))
            : formatFileSize(node.file.size);
        return (
          <div
            key={`${node.kind}:${node.path}`}
            role="treeitem"
            aria-level={depth + 1}
            aria-expanded={isFolder ? isOpen : undefined}
            aria-selected={isSelected}
            data-path={node.path}
            data-kind={node.kind}
            tabIndex={tabStop === node.path ? 0 : -1}
            draggable
            onDragStart={(e) => {
              e.dataTransfer.setData(DRAG_TYPE, node.path);
              e.dataTransfer.effectAllowed = "move";
            }}
            onFocus={() => setFocused(node.path)}
            onClick={() => {
              setFocused(node.path);
              if (isFolder) onFolder(node.path);
              else onFile(node.path);
            }}
            title={node.path}
            className={cn(
              "group relative flex h-7 cursor-pointer select-none [@media(hover:none)]:h-10 items-center gap-1.5 rounded-md pr-1 outline-none focus-visible:ring-1 focus-visible:ring-accent",
              isSelected ? "bg-selected text-fg" : "text-body hover:bg-hover",
              dropTarget === node.path && isFolder && "bg-accent-soft ring-1 ring-accent",
            )}
            style={{ paddingLeft: 6 + depth * 14 + (isFolder ? 0 : 18) }}
          >
            {isSelected && <span aria-hidden="true" className="absolute inset-y-1.5 left-0 w-0.5 rounded bg-accent" />}
            {depth > 0 && <Guides depth={depth} />}
            {isFolder && (
              <ChevronRight
                size={14}
                aria-hidden="true"
                className={cn("flex-none text-subtle transition-transform", isOpen && "rotate-90")}
                onClick={(e) => {
                  e.stopPropagation();
                  onToggle(node.path);
                }}
              />
            )}
            {isFolder ? (
              isOpen ? (
                <FolderOpen size={15} className="flex-none text-accent" aria-hidden="true" />
              ) : (
                <Folder size={15} className="flex-none text-accent" aria-hidden="true" />
              )
            ) : (
              <FileIcon path={node.path} contentType={node.file.contentType} />
            )}
            <span className="min-w-0 flex-1 truncate">
              <Highlight text={isFolder ? node.name : displayName(node.path)} query={searching ? query : ""} />
            </span>
            <span className="flex-none text-[11.5px] tabular-nums text-subtle group-focus-within:hidden group-hover:hidden [@media(hover:none)]:hidden">{meta}</span>
            <span
              className="hidden flex-none group-focus-within:block group-hover:block [@media(hover:none)]:block"
              onClick={(e) => e.stopPropagation()}
              onKeyDown={(e) => e.stopPropagation()}
            >
              <RowMenu label={t("files.moreFor", { name: node.name })} actions={actions(node.path, isFolder)} className="size-6 rounded-md" />
            </span>
            {node.kind === "file" && fileKind(node.path, node.file.contentType) === "image" && <ThumbHint projectId={projectId} file={node.file} />}
          </div>
        );
      })}
    </div>
  );
}

/** Thin lines down the left of nested rows, one per level, so the nesting reads at a glance. */
function Guides({ depth }: { depth: number }) {
  return (
    <>
      {Array.from({ length: depth }, (_, i) => (
        <span key={i} aria-hidden="true" className="pointer-events-none absolute inset-y-0 w-px bg-line" style={{ left: 13 + i * 14 }} />
      ))}
    </>
  );
}

function Highlight({ text, query }: { text: string; query: string }) {
  if (!query) return <>{text}</>;
  const at = text.toLocaleLowerCase().indexOf(query.toLocaleLowerCase());
  if (at < 0) return <>{text}</>;
  return (
    <>
      {text.slice(0, at)}
      <mark className="rounded-sm bg-accent-soft text-fg">{text.slice(at, at + query.length)}</mark>
      {text.slice(at + query.length)}
    </>
  );
}

/** A picture's small preview on hover, for folders full of screenshots with alike names. */
function ThumbHint({ projectId, file }: { projectId: string; file: ProjectFile }) {
  const [shown, setShown] = useState(false);
  const ref = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    const row = ref.current?.parentElement;
    if (!row || file.size > THUMB_LIMIT) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const enter = () => (timer = setTimeout(() => setShown(true), 450));
    const leave = () => {
      clearTimeout(timer);
      setShown(false);
    };
    // A press (opening the row's menu, say) hides it, so it never sits under the menu.
    row.addEventListener("pointerenter", enter);
    row.addEventListener("pointerleave", leave);
    row.addEventListener("pointerdown", leave);
    return () => {
      clearTimeout(timer);
      row.removeEventListener("pointerenter", enter);
      row.removeEventListener("pointerleave", leave);
      row.removeEventListener("pointerdown", leave);
    };
  }, [file.size]);
  return (
    <span ref={ref} className="contents">
      {shown && (
        <span className="pointer-events-none absolute left-8 top-full z-20 mt-1 rounded-lg border border-edge bg-menu p-1 shadow-[0_8px_30px_var(--color-shadow)]">
          <Thumb projectId={projectId} file={file} className="h-28 w-44" />
        </span>
      )}
    </span>
  );
}

/** A picture fetched like the preview does (same cache), drawn small. */
function Thumb({ projectId, file, className }: { projectId: string; file: ProjectFile; className?: string }) {
  const blob = useQuery({
    queryKey: ["projects", projectId, "file", file.path],
    queryFn: () => api.getFile(projectId, file.path),
    staleTime: 60_000,
  });
  const url = useMediaUrl(blob.data, file.path);
  return url ? (
    <img src={url} alt="" loading="lazy" className={cn("block object-cover object-top", className)} />
  ) : (
    <span className={cn("block animate-pulse bg-hover", className)} />
  );
}

/** Drag to set the tree's width; kept on this device. */
function ResizeHandle({ width, onWidth }: { width: number; onWidth: (w: number) => void }) {
  const t = useT();
  const set = (w: number) => {
    const next = Math.round(Math.min(MAX_WIDTH, Math.max(MIN_WIDTH, w)));
    onWidth(next);
    try {
      localStorage.setItem(WIDTH_KEY, String(next));
    } catch {
      // Not kept, still applied.
    }
  };
  return (
    <div
      role="separator"
      aria-orientation="vertical"
      aria-label={t("files.resize")}
      aria-valuenow={width}
      aria-valuemin={MIN_WIDTH}
      aria-valuemax={MAX_WIDTH}
      tabIndex={0}
      onKeyDown={(e) => {
        if (e.key === "ArrowLeft") set(width - 20);
        if (e.key === "ArrowRight") set(width + 20);
      }}
      onPointerDown={(e) => {
        e.preventDefault();
        const startX = e.clientX;
        const start = width;
        const onMove = (ev: PointerEvent) => set(start + ev.clientX - startX);
        const onUp = () => {
          removeEventListener("pointermove", onMove);
          removeEventListener("pointerup", onUp);
        };
        addEventListener("pointermove", onMove);
        addEventListener("pointerup", onUp);
      }}
      className="absolute inset-y-0 -right-1 z-10 w-2 cursor-col-resize outline-none hover:bg-accent-line focus-visible:bg-accent-line"
    />
  );
}

/** A grid of what a folder holds: subfolders, pictures as thumbnails, other files by their icon. */
function FolderView({
  projectId,
  folder,
  onFile,
  onFolder,
  onClose,
  menu,
}: {
  projectId: string;
  folder: FileFolder;
  onFile: (path: string) => void;
  onFolder: (path: string) => void;
  onClose: () => void;
  menu: ReactNode;
}) {
  const t = useT();
  const relative = useRelativeTime();
  const parts = folder.path.split("/");
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex min-h-14 flex-none items-center gap-1 border-b border-line bg-ground py-1.5 pl-4 pr-2">
        <div className="min-w-0 flex-1">
          {parts.length > 1 && (
            <nav aria-label={t("files.folderPath")} className="flex items-center gap-0.5 overflow-hidden whitespace-nowrap text-[11.5px] text-subtle">
              {parts.slice(0, -1).map((part, i) => (
                <span key={i} className="flex items-center gap-0.5">
                  {i > 0 && <ChevronRight size={11} aria-hidden="true" />}
                  <button type="button" onClick={() => onFolder(parts.slice(0, i + 1).join("/"))} className="truncate rounded px-0.5 hover:bg-hover hover:text-fg">
                    {part}
                  </button>
                </span>
              ))}
            </nav>
          )}
          <p className="truncate font-medium text-fg">{folder.name}</p>
          <p className="truncate text-[11.5px] text-subtle">
            {t("files.folderMeta", { count: String(folder.count), size: formatFileSize(folder.size) })}
            {folder.updatedAt && ` · ${relative(folder.updatedAt)}`}
          </p>
        </div>
        {menu}
        <IconButton type="button" onClick={onClose} aria-label={t("files.closePreview")} title={t("files.closePreview")}>
          <X size={16} />
        </IconButton>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto">
        <Grid projectId={projectId} nodes={folder.children} onFile={onFile} onFolder={onFolder} />
      </div>
    </div>
  );
}

/** What changed last in the project, shown when nothing is selected. */
function RecentView({ projectId, files, empty, onFile }: { projectId: string; files: ProjectFile[]; empty: boolean; onFile: (path: string) => void }) {
  const t = useT();
  const recent = useMemo(() => recentFiles(files), [files]);
  if (empty)
    return (
      <div className="flex flex-1 items-center justify-center p-6 text-center">
        <p className="max-w-sm text-[13px] text-subtle">{t("knowledge.filesEmpty")}</p>
      </div>
    );
  return (
    <div className="min-h-0 flex-1 overflow-y-auto">
      <h2 className="flex items-center gap-2 px-4 pt-4 text-xs text-subtle">
        <Clock size={13} aria-hidden="true" />
        {t("files.recent")}
      </h2>
      <Grid projectId={projectId} nodes={recent.map((f) => ({ kind: "file", name: f.path.split("/").at(-1)!, path: f.path, file: f }))} onFile={onFile} showFolder />
      <p className="px-4 pb-4 text-xs text-subtle">{t("knowledge.filesIntro")}</p>
    </div>
  );
}

function Grid({
  projectId,
  nodes,
  onFile,
  onFolder,
  showFolder,
}: {
  projectId: string;
  nodes: FileTreeNode[];
  onFile: (path: string) => void;
  onFolder?: (path: string) => void;
  showFolder?: boolean;
}) {
  const t = useT();
  const relative = useRelativeTime();
  return (
    <ul className="grid grid-cols-[repeat(auto-fill,minmax(160px,1fr))] gap-3 p-4">
      {nodes.map((node) => (
        <li key={node.path}>
          <button
            type="button"
            onClick={() => (node.kind === "folder" ? onFolder?.(node.path) : onFile(node.path))}
            title={node.path}
            className="group flex w-full flex-col overflow-hidden rounded-xl border border-line bg-raised text-left hover:border-edge-strong focus-visible:border-accent focus-visible:outline-none"
          >
            <span className="grid aspect-[16/10] w-full place-items-center overflow-hidden border-b border-line bg-panel">
              {node.kind === "folder" ? (
                <Folder size={28} className="text-accent" aria-hidden="true" />
              ) : fileKind(node.path, node.file.contentType) === "image" && node.file.size <= THUMB_LIMIT ? (
                <LazyThumb projectId={projectId} file={node.file} />
              ) : (
                <FileIcon path={node.path} contentType={node.file.contentType} size={28} />
              )}
            </span>
            <span className="flex min-w-0 flex-col px-2.5 py-2">
              <span className="truncate text-[12.5px] font-medium text-fg">{node.kind === "folder" ? node.name : displayName(node.path)}</span>
              <span className="truncate text-[11px] text-subtle">
                {node.kind === "folder"
                  ? t("files.folderMeta", { count: String(node.count), size: formatFileSize(node.size) })
                  : showFolder && node.path.includes("/")
                    ? `${parentOf(node.path)} · ${relative(node.file.updatedAt)}`
                    : `${formatFileSize(node.file.size)} · ${relative(node.file.updatedAt)}`}
              </span>
            </span>
          </button>
        </li>
      ))}
    </ul>
  );
}

/** A thumbnail that loads once its card scrolls near the view. */
function LazyThumb({ projectId, file }: { projectId: string; file: ProjectFile }) {
  const ref = useRef<HTMLSpanElement>(null);
  const [near, setNear] = useState(false);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const observer = new IntersectionObserver(([e]) => e?.isIntersecting && setNear(true), { rootMargin: "200px" });
    observer.observe(el);
    return () => observer.disconnect();
  }, []);
  return <span ref={ref} className="block size-full">{near ? <Thumb projectId={projectId} file={file} className="size-full" /> : null}</span>;
}

function collectFolders(root: FileFolder): string[] {
  const out: string[] = [];
  const walk = (f: FileFolder) => {
    for (const c of f.children) if (c.kind === "folder") (out.push(c.path), walk(c));
  };
  walk(root);
  return out;
}

/**
 * Rename (a new name in the same folder) or move (a folder to put it in; a new folder is made by
 * typing its path). Old links in messages keep pointing at the old path, which the dialog says.
 */
function PathDialog({
  mode,
  path,
  isFolder,
  folders,
  onClose,
  onSubmit,
}: {
  mode: "rename" | "move";
  path: string;
  isFolder: boolean;
  folders: string[];
  onClose: () => void;
  /** Resolves with why it was refused, or null when done. */
  onSubmit: (to: string) => Promise<string | null>;
}) {
  const t = useT();
  const ref = useRef<HTMLDialogElement>(null);
  const name = path.split("/").at(-1)!;
  const parent = parentOf(path);
  const [value, setValue] = useState(mode === "rename" ? name : parent);
  const [busy, setBusy] = useState(false);
  const [refused, setRefused] = useState<string | null>(null);
  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    dialog.showModal();
    return () => dialog.close();
  }, []);
  const clean = value.trim().replace(/^\/+|\/+$/g, "");
  const to = mode === "rename" ? (parent ? `${parent}/${clean}` : clean) : clean ? `${clean}/${name}` : name;
  const invalid = mode === "rename" ? !clean || clean.includes("/") : false;
  const choices = folders.filter((f) => f !== path && !f.startsWith(`${path}/`));
  return (
    <dialog
      ref={ref}
      // In development React closes and opens it again on mount; only a close that stays closed counts.
      onClose={(e) => !e.currentTarget.open && onClose()}
      onClick={(e) => e.target === e.currentTarget && onClose()}
      className="m-auto w-[min(440px,calc(100vw-32px))] rounded-2xl border border-line bg-ground p-0 text-fg shadow-2xl backdrop:bg-black/60"
    >
      <form
        onSubmit={async (e) => {
          e.preventDefault();
          if (invalid || busy) return;
          setBusy(true);
          setRefused(await onSubmit(to));
          setBusy(false);
        }}
        className="flex flex-col gap-3 p-5"
      >
        <h2 className="text-[15px] font-semibold">
          {mode === "rename" ? (isFolder ? t("files.renameFolder") : t("files.renameFile")) : t("files.moveTitle", { name })}
        </h2>
        <label className="flex flex-col gap-1.5 text-[13px] text-muted">
          {mode === "rename" ? t("files.newName") : t("files.targetFolder")}
          <Input
            autoFocus
            value={value}
            onChange={(e) => {
              setValue(e.target.value);
              setRefused(null);
            }}
            onFocus={(e) => {
              // The name is selected without its extension, ready to type over.
              if (mode !== "rename" || isFolder) return e.currentTarget.select();
              const dot = e.currentTarget.value.lastIndexOf(".");
              e.currentTarget.setSelectionRange(0, dot > 0 ? dot : e.currentTarget.value.length);
            }}
            list={mode === "move" ? "file-folders" : undefined}
            placeholder={mode === "move" ? t("files.topFolder") : undefined}
            className="font-mono text-[13px]"
          />
          {mode === "move" && (
            <datalist id="file-folders">
              {choices.map((f) => (
                <option key={f} value={f} />
              ))}
            </datalist>
          )}
        </label>
        <p className="text-xs text-subtle">
          {t("files.newPath")} <span className="font-mono text-muted">{to || "…"}</span>
        </p>
        {refused && (
          <p role="alert" className="text-[13px] text-bad">
            {refused}
          </p>
        )}
        <p className="text-xs text-subtle">{t("files.moveLinksNote")}</p>
        <div className="mt-1 flex justify-end gap-2">
          <GhostButton type="button" onClick={onClose} className="h-9 px-3">
            {t("common.cancel")}
          </GhostButton>
          <Button type="submit" disabled={invalid || busy || to === path}>
            {mode === "rename" ? t("files.rename") : t("files.move")}
          </Button>
        </div>
      </form>
    </dialog>
  );
}
