type EscapeWindow = Pick<Window, "addEventListener" | "removeEventListener" | "setTimeout" | "document">;

/**
 * Keeps Escape in the page, so it never takes the desktop app's window out of full screen on macOS.
 *
 * WKWebView hands a key the page did not cancel back to the window, and a full-screen window takes
 * an Escape nobody handled (`cancelOperation:`) as "leave full screen". The app closes threads,
 * popovers and forms on Escape without always cancelling it, and WebKit's own Escape step, closing
 * the open modal dialog, does not count as handled either: closing anything left full screen too.
 *
 * Cancels every Escape once the page's own listeners have had it and, as cancelling also stops
 * WebKit's step, closes the open modal dialog itself the way WebKit would. A search box with text
 * keeps WebKit's step (it clears the box), which does count as handled. A listener that stops an
 * Escape on its way has handled it and cancels it itself. Returns a function that undoes it.
 */
export function keepEscapeInPage(win: EscapeWindow): () => void {
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key !== "Escape" || event.isComposing) return;
    // Added while the event is still on its way down, so it runs after every other listener,
    // the window's own included.
    const settle = (e: Event) => {
      if (e !== event) return;
      win.removeEventListener("keydown", settle);
      if (event.defaultPrevented || clearsSearch(event.target)) return;
      event.preventDefault();
      cancelDialog(win.document, event.target);
    };
    win.addEventListener("keydown", settle);
    // A listener stopped the event before it came back up to the window.
    win.setTimeout(() => win.removeEventListener("keydown", settle));
  };
  win.addEventListener("keydown", onKeyDown, true);
  return () => win.removeEventListener("keydown", onKeyDown, true);
}

function clearsSearch(target: EventTarget | null): boolean {
  const input = target as HTMLInputElement | null;
  return input?.tagName === "INPUT" && input.type === "search" && input.value !== "";
}

/**
 * What WebKit does on Escape with a modal dialog open: a `cancel` event, then the dialog closes
 * unless that was cancelled. A modal dialog makes the rest of the page inert, so the Escape comes
 * from inside the top one; else (focus on the page's body) the last one open.
 */
function cancelDialog(doc: Document, target: EventTarget | null) {
  const dialog =
    ((target as Element | null)?.closest?.("dialog[open]") as HTMLDialogElement | null) ??
    [...doc.querySelectorAll<HTMLDialogElement>("dialog[open]")].at(-1);
  if (dialog?.dispatchEvent(new Event("cancel", { cancelable: true }))) dialog.close();
}
