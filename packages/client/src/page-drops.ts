type DropWindow = Pick<Window, "addEventListener" | "removeEventListener">;

/**
 * Keeps a dropped file or link from replacing the desktop app's page.
 *
 * Drags reach the page there (`dragDropEnabled: false` in tauri.conf.json), so the webview also does
 * what a browser does with a file or link dropped where nothing takes it: it opens it, in the app's own
 * window, with no way back. Refuses those drops once the page's own listeners have had them. A link can
 * still be dropped into a text field and a file onto a file input. Returns a function that undoes it.
 */
export function keepDropsInPage(win: DropWindow): () => void {
  const refuse = (event: DragEvent) => {
    const data = event.dataTransfer;
    if (event.defaultPrevented || !data) return;
    const files = data.types.includes("Files");
    if (!files && !data.types.includes("text/uri-list")) return;
    if (takes(event.target, files)) return;
    event.preventDefault();
    data.dropEffect = "none";
  };
  win.addEventListener("dragover", refuse);
  win.addEventListener("drop", refuse);
  return () => {
    win.removeEventListener("dragover", refuse);
    win.removeEventListener("drop", refuse);
  };
}

/** Whether the webview itself puts the drop into the field under it. */
function takes(target: EventTarget | null, files: boolean): boolean {
  const field = target as HTMLInputElement | null;
  if (field?.tagName === "INPUT") return (field.type === "file") === files;
  return !files && (field?.tagName === "TEXTAREA" || field?.isContentEditable === true);
}
