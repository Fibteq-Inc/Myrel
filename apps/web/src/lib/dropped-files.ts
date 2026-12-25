/** A file someone picked or dropped, with its path from the picked folder down (just its name when loose). */
export type PickedFile = { file: File; path: string };

/** Files from an <input>; a folder picker (webkitdirectory) gives each its path inside the folder. */
export function pickedFiles(files: Iterable<File>): PickedFile[] {
  return [...files].map((file) => ({ file, path: file.webkitRelativePath || file.name }));
}

/**
 * What was dropped, with dropped folders read to the bottom. The browser empties the drop's data once
 * its event handler returns, so the entries are taken before the first await.
 */
export async function droppedFiles(data: DataTransfer): Promise<PickedFile[]> {
  const entries = [...data.items].map((item) => (item.kind === "file" ? (item.webkitGetAsEntry?.() ?? null) : null)).filter((e) => e !== null);
  if (!entries.some((e) => e.isDirectory)) return pickedFiles(data.files);
  const found: PickedFile[] = [];
  const walk = async (entry: FileSystemEntry, parent: string): Promise<void> => {
    const path = parent ? `${parent}/${entry.name}` : entry.name;
    if (entry.isFile) {
      const file = await new Promise<File>((resolve, reject) => (entry as FileSystemFileEntry).file(resolve, reject));
      found.push({ file, path });
      return;
    }
    // Not worth reading only to leave out: these hold most of a code folder's files (see folderUploadPaths).
    if (entry.name === "node_modules" || entry.name === ".git") return;
    const reader = (entry as FileSystemDirectoryEntry).createReader();
    // A read gives at most 100 entries; an empty one means the end.
    for (;;) {
      const batch = await new Promise<FileSystemEntry[]>((resolve, reject) => reader.readEntries(resolve, reject));
      if (!batch.length) return;
      for (const child of batch) await walk(child, path);
    }
  };
  for (const entry of entries) await walk(entry, "");
  return found;
}
