import { useT } from "@myrel/i18n/react";
import { isLongPaste, MAX_MESSAGE_LENGTH, type ProjectFile } from "@myrel/protocol";
import { ArrowUp, Paperclip } from "lucide-react";
import {
  type FormEvent,
  type KeyboardEvent,
  type ReactNode,
  type Ref,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { useDraft } from "../../lib/drafts";
import { cn, errorMessage } from "../../lib/ui";
import { PendingAttachments } from "../files";

/** `text` is set for a long paste that was turned into a file, so it can go back into the message. */
type Pending = { id: string; name: string; file?: ProjectFile; error?: string; text?: string };

/** A command typed as "/name rest" in the box: picking it runs it with the rest instead of sending. */
export type SlashCommand = { name: string; description: string; icon?: ReactNode; run: (rest: string) => void };

/** Lets a parent put text in the box, e.g. an example task picked from an empty chat. */
export type ComposerHandle = {
  /** Replaces the draft with `text`, focuses the box and selects `select` (start, end). */
  fill: (text: string, select?: [number, number]) => void;
};

/**
 * The message box: grows with the text, Enter sends, Shift+Enter breaks the
 * line. `tools` renders in the bottom bar, left of Send (attachments, model
 * picker and the like plug in there). With `onUpload`, files can be attached
 * (paperclip, paste or drop); they upload right away and are sent by path.
 * A long text paste is attached as a .txt file the same way, with a way to
 * put it back into the message. With `draftKey`, unsent text is kept on this
 * device under that key and comes back when the composer opens again. With `commands`, typing "/"
 * lists them above the box; Enter or a click runs the one picked with the rest of the text.
 */
export function Composer({
  placeholder,
  onSend,
  onUpload,
  disabled,
  tools,
  autoFocus,
  handle,
  draftKey,
  commands,
}: {
  placeholder: string;
  /** `attachments` are paths of files already uploaded with `onUpload`. */
  onSend: (body: string, attachments: string[]) => void;
  onUpload?: (file: File) => Promise<ProjectFile>;
  disabled?: boolean;
  tools?: ReactNode;
  autoFocus?: boolean;
  handle?: Ref<ComposerHandle>;
  /** Where the unsent text is kept, from `draftKey()`. */
  draftKey?: string;
  commands?: SlashCommand[];
}) {
  const t = useT();
  const [draft, setDraft] = useDraft(draftKey);
  const ref = useRef<HTMLTextAreaElement>(null);
  const picker = useRef<HTMLInputElement>(null);
  const [pending, setPending] = useState<Pending[]>([]);
  const uploading = pending.some((p) => !p.file && !p.error);
  const ready = pending.flatMap((p) => (p.file ? [p.file.path] : []));

  function attach(files: File[], text?: string) {
    if (!onUpload) return;
    for (const file of files) {
      const id = crypto.randomUUID();
      setPending((list) => [...list, { id, name: file.name, text }]);
      onUpload(file).then(
        (uploaded) => setPending((list) => list.map((p) => (p.id === id ? { ...p, file: uploaded } : p))),
        (err) => setPending((list) => list.map((p) => (p.id === id ? { ...p, error: errorMessage(err, t) } : p))),
      );
    }
  }

  function attachText(text: string) {
    const time = new Date().toTimeString().slice(0, 8).replaceAll(":", "-");
    const name = t("composer.pastedFileName", { time });
    attach([new File([text], name, { type: "text/plain" })], text);
  }

  /** Puts a pasted file's text back into the message (the uploaded copy stays in the project files). */
  function inline(id: string) {
    const item = pending.find((p) => p.id === id);
    if (item?.text === undefined) return;
    setPending((list) => list.filter((p) => p.id !== id));
    setDraft((d) => (d ? `${d}\n${item.text}` : item.text!));
    ref.current?.focus();
  }

  // The selection waits for the new draft to render.
  const selection = useRef<[number, number] | null>(null);
  useImperativeHandle(handle, () => ({
    fill(text, select) {
      selection.current = select ?? [text.length, text.length];
      setDraft(text);
    },
  }));

  // Grow with the text, up to a cap.
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, 240)}px`;
    if (selection.current) {
      el.focus();
      el.setSelectionRange(...selection.current);
      selection.current = null;
    }
  }, [draft]);

  function submit(e?: FormEvent) {
    e?.preventDefault();
    const body = draft.trim();
    if ((!body && ready.length === 0) || disabled || uploading) return;
    onSend(body, ready);
    setDraft("");
    setPending([]);
  }

  // "/go" lists the commands that start so; "/goal fix it" keeps only the one named, with its rest.
  const slash = /^\/(\S*)(?:\s+([\s\S]*))?$/.exec(draft);
  const [dismissed, setDismissed] = useState<string | null>(null);
  const [active, setActive] = useState(0);
  const matches =
    slash && commands && dismissed !== draft
      ? commands.filter((c) => (slash[2] === undefined ? c.name.startsWith(slash[1]!) : c.name === slash[1]))
      : [];
  const picked = matches[Math.min(active, matches.length - 1)];

  function run(command: SlashCommand) {
    const rest = (slash?.[2] ?? "").trim();
    setDraft("");
    setActive(0);
    command.run(rest);
  }

  function onKeyDown(e: KeyboardEvent<HTMLTextAreaElement>) {
    if (picked && !e.nativeEvent.isComposing) {
      if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        e.preventDefault();
        const step = e.key === "ArrowDown" ? 1 : -1;
        setActive((i) => (Math.min(i, matches.length - 1) + step + matches.length) % matches.length);
        return;
      }
      if ((e.key === "Enter" && !e.shiftKey) || e.key === "Tab") {
        e.preventDefault();
        run(picked);
        return;
      }
      if (e.key === "Escape") {
        e.preventDefault();
        setDismissed(draft);
        return;
      }
    }
    if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) submit(e);
  }

  return (
    <form
      onSubmit={submit}
      onDragOver={(e) => onUpload && e.preventDefault()}
      onDrop={(e) => {
        if (!onUpload || e.dataTransfer.files.length === 0) return;
        e.preventDefault();
        attach([...e.dataTransfer.files]);
      }}
      className="relative px-4 pb-4 pt-2 sm:px-5"
    >
      {picked && (
        <div
          role="listbox"
          aria-label={t("composer.commands")}
          className="absolute inset-x-4 bottom-full z-10 -mb-1 overflow-hidden rounded-xl border border-edge bg-ground p-1 shadow-2xl sm:inset-x-5"
        >
          {matches.map((c) => (
            <button
              key={c.name}
              type="button"
              role="option"
              aria-selected={c === picked}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => run(c)}
              onMouseEnter={() => setActive(matches.indexOf(c))}
              className={cn("flex w-full items-center gap-3 rounded-lg px-3 py-2 text-left text-sm", c === picked && "bg-hover")}
            >
              <span className={cn("flex-none", c === picked ? "text-accent" : "text-subtle")}>{c.icon}</span>
              <span className="flex-none font-mono text-[13px] text-fg">/{c.name}</span>
              <span className="min-w-0 truncate text-muted">{c.description}</span>
              {c === picked && <span className="ml-auto hidden flex-none text-xs text-subtle sm:inline">Enter</span>}
            </button>
          ))}
        </div>
      )}
      <div
        className="flex cursor-text flex-col gap-1 rounded-2xl border border-edge bg-raised px-3.5 pb-2 pt-3 shadow-[0_8px_24px_rgba(0,0,0,0.25)] light:shadow-[0_8px_24px_rgba(20,20,30,0.08)] transition-colors focus-within:border-edge-strong"
        onClick={() => ref.current?.focus()}
      >
        <PendingAttachments
          items={pending}
          onRemove={(id) => setPending((list) => list.filter((p) => p.id !== id))}
          onInline={inline}
          canInline={(item) => item.text !== undefined && draft.length + item.text.length <= MAX_MESSAGE_LENGTH}
        />
        <textarea
          ref={ref}
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={onKeyDown}
          onPaste={(e) => {
            if (!onUpload) return;
            if (e.clipboardData.files.length > 0) {
              e.preventDefault();
              attach([...e.clipboardData.files]);
              return;
            }
            const text = e.clipboardData.getData("text/plain");
            if (isLongPaste(text)) {
              e.preventDefault();
              attachText(text);
            }
          }}
          rows={1}
          aria-label={placeholder}
          placeholder={placeholder}
          autoFocus={autoFocus}
          className="max-h-[240px] min-h-6 resize-none bg-transparent text-fg outline-none placeholder:text-subtle"
        />
        <div className="@container -mr-1.5 flex items-center gap-1">
          {onUpload && (
            <>
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  picker.current?.click();
                }}
                aria-label={t("composer.attach")}
                title={t("composer.attach")}
                className="flex size-8 flex-none items-center justify-center rounded-lg text-muted hover:bg-hover hover:text-fg"
              >
                <Paperclip size={16} />
              </button>
              <input
                ref={picker}
                type="file"
                multiple
                hidden
                onChange={(e) => {
                  attach([...(e.target.files ?? [])]);
                  e.target.value = "";
                }}
              />
            </>
          )}
          {tools}
          <span className="ml-auto hidden pr-2 text-[11px] text-subtle sm:inline">
            {draft ? t("composer.newLineHint") : ""}
          </span>
          <button
            type="submit"
            aria-label={t("composer.send")}
            disabled={(!draft.trim() && ready.length === 0) || uploading || disabled}
            className="flex size-8 flex-none items-center justify-center rounded-[10px] bg-accent text-ground transition-opacity disabled:opacity-35 max-sm:ml-auto"
          >
            <ArrowUp size={17} strokeWidth={2.3} />
          </button>
        </div>
      </div>
    </form>
  );
}
