import { fenceLanguage } from "@myrel/client";
import { useT } from "@myrel/i18n/react";
import {
  DECISION_LANG,
  type DecisionAnswer,
  decisionIndex,
  decisionsIn,
  type FileRef,
  type FileRefContext,
  isLocalHref,
  mayBeFileName,
  parseDecision,
  resolveFileCode,
  resolveFileHref,
  splitFilePaths,
  threadIdFromHref,
  withoutDecisions,
} from "@myrel/protocol";
import { Link } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { Check, Copy, FileText, MessagesSquare, MonitorSmartphone } from "lucide-react";
import { Fragment, memo, type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import Markdown, { type Components } from "react-markdown";
import remarkGfm from "remark-gfm";
import { filesQuery, runnersQuery, workspaceQuery } from "../../lib/api";
import { CodeTokens, useCodeLines } from "../../lib/highlight";
import { FilePreview, ImageFileViewer, isImageFile } from "../files";
import { useProjectIds, useProjectView } from "../project-view";
import { DecisionCard, DecisionSteps } from "./decision-card";

export type DecisionHandlers = {
  /** What answered each of the message's decision cards, in order (decisionState); undefined while open. */
  answers?: readonly (DecisionAnswer | undefined)[];
  /** `card`: which of the message's cards the option is on. */
  onChoose?: (label: string, card: number) => void;
};

/** An agent message body: GitHub-flavored Markdown, code blocks with a copy button, decision cards. */
export function MessageMarkdown({ body, decision }: { body: string; decision?: DecisionHandlers }) {
  // Parsing Markdown is the costly part of drawing a message; the body is parsed again only when it
  // (or its cards' answers) changes, however often the conversation around it redraws.
  const latest = useRef(decision?.onChoose);
  latest.current = decision?.onChoose;
  const onChoose = useCallback((label: string, card: number) => latest.current?.(label, card), []);
  // Questions asked together are one card under the rest of the message, answered in turn.
  const steps = useMemo(() => {
    const cards = decisionsIn(body);
    return cards.length > 1 ? { cards, text: withoutDecisions(body) } : null;
  }, [body]);
  if (steps && decision) {
    return (
      <div className="flex flex-col gap-3">
        {steps.text && <MarkdownBody body={steps.text} />}
        <DecisionSteps decisions={steps.cards} answers={decision.answers} onChoose={decision.onChoose ? onChoose : undefined} />
      </div>
    );
  }
  return <MarkdownBody body={body} answers={decision?.answers} onChoose={decision?.onChoose ? onChoose : undefined} />;
}

type BodyProps = { body: string; answers?: readonly (DecisionAnswer | undefined)[]; onChoose?: (label: string, card: number) => void };

/** The cards' answers are worked out again on each redraw of the conversation, so they compare by value. */
function sameBody(a: BodyProps, b: BodyProps): boolean {
  if (a.body !== b.body || a.onChoose !== b.onChoose) return false;
  if (a.answers === b.answers) return true;
  return !!a.answers && !!b.answers && a.answers.length === b.answers.length && a.answers.every((x, i) => x === b.answers![i]);
}

const MarkdownBody = memo(function MarkdownBody({
  body,
  answers,
  onChoose,
}: BodyProps) {
  const t = useT();
  const { projectId } = useProjectIds();
  const files = useMentionedFiles(body, useProjectFiles(projectId));
  // react-markdown parses again on every draw, so the drawn body is kept until what it shows changes:
  // the project's file list arriving after the conversation (or a thread opening beside it) leaves it be.
  return useMemo(() => {
    const components: Components = {
      pre: ({ children }) => <>{children}</>,
      code: ({ className, children }) => {
        const lang = /language-([\w-]+)/.exec(className ?? "")?.[1];
        const text = String(children ?? "");
        // Inline code has no language and no newline. A file's path in it opens the file.
        if (!lang && !text.includes("\n")) {
          if (projectId && mayBeFileName(text)) return <FileCode projectId={projectId} code={text} />;
          return <code>{children}</code>;
        }
        if (lang === DECISION_LANG) {
          const parsed = parseDecision(text);
          if (parsed) {
            // Each card answers on its own: a pick on one leaves the message's other cards open.
            const card = Math.max(0, decisionIndex(body, parsed));
            return (
              <DecisionCard
                decision={parsed}
                answer={answers?.[card]}
                onChoose={onChoose && ((label) => onChoose(label, card))}
              />
            );
          }
        }
        return <CodeBlock lang={lang}>{text.replace(/\n$/, "")}</CodeBlock>;
      },
      a: ({ href, children }) => {
        // [Title](#thr_…) opens that thread's panel.
        const linked = threadIdFromHref(href);
        if (linked && projectId) return <ThreadLink projectId={projectId} threadId={linked}>{children}</ThreadLink>;
        // A file: in the project's files, or one the agent wrote in the project's folders on a computer (DURUM.md, /Users/…/notes.md).
        if (href && projectId && isLocalHref(href)) {
          return (
            <FileLink projectId={projectId} href={href}>
              {children}
            </FileLink>
          );
        }
        return (
          <a href={href} target="_blank" rel="noreferrer">
            {children}
          </a>
        );
      },
      // A picture from the web stays a link until someone opens it: loading it at once would send
      // whatever an agent put in its address to that host, whoever reads the message.
      img: ({ src, alt }) =>
        typeof src === "string" && REMOTE.test(src) ? (
          <a href={src} target="_blank" rel="noreferrer nofollow">
            {t("issues.image", { alt: alt || src })}
          </a>
        ) : (
          <img src={src} alt={alt} />
        ),
    };
    return (
      <div className="prose-myrel">
        <Markdown remarkPlugins={[remarkGfm, remarkFilePaths(files)]} components={components}>
          {body}
        </Markdown>
      </div>
    );
  }, [body, files, projectId, answers, onChoose, t]);
}, sameBody);

const OUTSIDE_LINK = /^(https?:|mailto:)/i;
/** An address on another host (or protocol-relative), which an image must not load by itself. */
const REMOTE = /^(https?:)?\/\//i;

/**
 * Markdown from outside the project (an issue, its comments), read by people. Unlike an agent's
 * message it can open nothing of the project: no decision cards, thread or file links. Only web and
 * mail links work, and an image stays a link: loading it would tell its host who read this.
 */
export const OutsideMarkdown = memo(function OutsideMarkdown({ body }: { body: string }) {
  const t = useT();
  const components: Components = {
    pre: ({ children }) => <>{children}</>,
    code: ({ className, children }) => {
      const lang = /language-([\w-]+)/.exec(className ?? "")?.[1];
      const text = String(children ?? "");
      if (!lang && !text.includes("\n")) return <code>{children}</code>;
      return <CodeBlock lang={lang}>{text.replace(/\n$/, "")}</CodeBlock>;
    },
    a: ({ href, children }) =>
      href && OUTSIDE_LINK.test(href) ? (
        <a href={href} target="_blank" rel="noreferrer nofollow">
          {children}
        </a>
      ) : (
        <>{children}</>
      ),
    img: ({ src, alt }) =>
      typeof src === "string" && OUTSIDE_LINK.test(src) ? (
        <a href={src} target="_blank" rel="noreferrer nofollow">
          {t("issues.image", { alt: alt || src })}
        </a>
      ) : (
        <>{alt}</>
      ),
  };
  return (
    <div className="prose-myrel break-words">
      <Markdown remarkPlugins={[remarkGfm]} components={components}>
        {body}
      </Markdown>
    </div>
  );
});

/** The project's file paths; none outside a project. */
function useProjectFiles(projectId: string | undefined): ReadonlySet<string> {
  const files = useQuery({ ...filesQuery(projectId ?? ""), staleTime: 30_000, enabled: !!projectId });
  return useMemo(() => new Set(files.data?.map((f) => f.path)), [files.data]);
}

const NO_FILES: ReadonlySet<string> = new Set();
/** Project file paths by their last part, built once per file list. */
const byName = new WeakMap<ReadonlySet<string>, Map<string, string[]>>();

/**
 * The project files a body may name, the same set while those stay the same: a message that names
 * none is not parsed again when the file list arrives or changes. A path in the text keeps its last
 * part as written, so a body without it cannot name the file; escapes and entities (`\_`, `&#95;`)
 * can hide it, so a body with them is matched against every file.
 */
function useMentionedFiles(body: string, projectFiles: ReadonlySet<string>): ReadonlySet<string> {
  const mentioned = useMemo(() => {
    if (projectFiles.size === 0) return NO_FILES;
    if (body.includes("\\") || body.includes("&")) return projectFiles;
    let names = byName.get(projectFiles);
    if (!names) {
      names = new Map();
      for (const path of projectFiles) {
        const name = path.slice(path.lastIndexOf("/") + 1);
        const list = names.get(name);
        if (list) list.push(path);
        else names.set(name, [path]);
      }
      byName.set(projectFiles, names);
    }
    const found: string[] = [];
    for (const [name, paths] of names) if (body.includes(name)) found.push(...paths);
    return found.length ? new Set(found) : NO_FILES;
  }, [body, projectFiles]);
  const kept = useRef(mentioned);
  if (kept.current !== mentioned && !sameSet(kept.current, mentioned)) kept.current = mentioned;
  return kept.current;
}

function sameSet(a: ReadonlySet<string>, b: ReadonlySet<string>): boolean {
  if (a.size !== b.size) return false;
  for (const x of a) if (!b.has(x)) return false;
  return true;
}

type MdNode = { type: string; value?: string; url?: string; children?: MdNode[] };

/**
 * Turns project file paths written as plain text into links, so they open like `[x](path)` does:
 * agents do not always link the files they name.
 */
function remarkFilePaths(projectFiles: ReadonlySet<string>) {
  const walk = (node: MdNode) => {
    if (!node.children || node.type === "link" || node.type === "linkReference") return;
    node.children = node.children.flatMap((child): MdNode[] => {
      if (child.type !== "text") {
        walk(child);
        return [child];
      }
      const parts = splitFilePaths(child.value ?? "", projectFiles);
      if (parts.length === 1 && typeof parts[0] === "string") return [child];
      return parts.map((part) =>
        typeof part === "string"
          ? { type: "text", value: part }
          : { type: "link", url: part.path, children: [{ type: "text", value: part.text }] },
      );
    });
  };
  return () => (tree: MdNode) => {
    if (projectFiles.size > 0) walk(tree);
  };
}

/** What file paths in this project's messages can open: its files, and its local folder if it has one. */
function useFileRefContext(projectId: string): FileRefContext {
  const files = useQuery({ ...filesQuery(projectId), staleTime: 30_000 });
  const workspace = useQuery(workspaceQuery(projectId));
  const runners = useQuery({ ...runnersQuery, enabled: !!workspace.data });
  const runnerId = workspace.data?.runnerId;
  const mine = !!runnerId && !!runners.data?.some((r) => r.id === runnerId);
  const projectFiles = useMemo(() => new Set(files.data?.map((f) => f.path)), [files.data]);
  return { projectFiles, workspace: runnerId ? (mine ? "mine" : "other") : null };
}

/** A link to a path: a file chip when it can be opened, otherwise an ordinary link. */
function FileLink({ projectId, href, children }: { projectId: string; href: string; children: ReactNode }) {
  const file = resolveFileHref(href, useFileRefContext(projectId));
  if (!file) {
    return (
      <a href={href} target="_blank" rel="noreferrer">
        {children}
      </a>
    );
  }
  return (
    <FileChip projectId={projectId} file={file}>
      {children}
    </FileChip>
  );
}

/** Inline code naming a file: a file chip when it can be opened, otherwise just code. */
function FileCode({ projectId, code }: { projectId: string; code: string }) {
  const file = resolveFileCode(code, useFileRefContext(projectId));
  if (!file) return <code>{code}</code>;
  return (
    <FileChip projectId={projectId} file={file}>
      <code className="bg-transparent p-0">{code}</code>
    </FileChip>
  );
}

/** Opens a file in a preview: a project file, or one read from the computer the project's folder is on. */
function FileChip({ projectId, file, children }: { projectId: string; file: FileRef; children: ReactNode }) {
  const t = useT();
  // Read here rather than by the message, so a thread opening beside the conversation does not redraw its messages.
  const { threadId } = useProjectIds();
  const [open, setOpen] = useState(false);
  const elsewhere = file.kind === "elsewhere";
  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        title={elsewhere ? t("files.onOtherComputer") : file.path}
        className={`inline-flex items-baseline gap-1 rounded-md border border-line bg-raised px-1.5 font-medium transition-colors hover:border-edge ${elsewhere ? "text-muted" : "text-fg"}`}
      >
        {elsewhere ? (
          <MonitorSmartphone size={13} className="flex-none self-center text-subtle" aria-hidden="true" />
        ) : (
          <FileText size={13} className="flex-none self-center text-subtle" aria-hidden="true" />
        )}
        {children}
      </button>
      {/* In a portal: the link sits inside a paragraph, which cannot hold the preview's blocks. */}
      {open &&
        createPortal(
          !elsewhere && isImageFile(file.path) ? (
            <ImageFileDialog projectId={projectId} threadId={threadId} file={file} onClose={() => setOpen(false)} />
          ) : (
            <FileDialog projectId={projectId} threadId={threadId} file={file} onClose={() => setOpen(false)} />
          ),
          document.body,
        )}
    </>
  );
}

/** A picture goes straight to the full-screen viewer; a project file's also leads on to the files tab. */
function ImageFileDialog({ projectId, threadId, file, onClose }: { projectId: string; threadId?: string; file: FileRef; onClose: () => void }) {
  const { go } = useProjectView();
  return (
    <ImageFileViewer
      projectId={projectId}
      path={file.path}
      local={file.kind === "local" ? { threadId } : undefined}
      onClose={onClose}
      onOpenInFiles={
        file.kind === "project"
          ? () => {
              onClose();
              go("files", { item: file.path });
            }
          : undefined
      }
    />
  );
}

function FileDialog({ projectId, threadId, file, onClose }: { projectId: string; threadId?: string; file: FileRef; onClose: () => void }) {
  const t = useT();
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    dialog.showModal();
    return () => dialog.close();
  }, []);
  const elsewhere = file.kind === "elsewhere";
  return (
    <dialog
      ref={ref}
      onClose={onClose}
      onClick={(e) => e.target === e.currentTarget && onClose()}
      className={`m-auto open:flex w-[min(860px,calc(100vw-32px))] flex-col overflow-hidden rounded-2xl border border-line bg-ground p-0 text-[13px] text-fg shadow-2xl backdrop:bg-black/60 ${elsewhere ? "" : "h-[min(80vh,900px)]"}`}
    >
      {elsewhere ? (
        <div className="flex flex-col gap-3 p-5">
          <p className="truncate font-mono text-[12.5px] text-muted" title={file.path}>
            {file.path}
          </p>
          <p className="text-body">{t("files.onOtherComputerBody")}</p>
          <button type="button" onClick={onClose} className="self-end rounded-lg border border-edge px-3 py-1.5 hover:bg-hover">
            {t("common.close")}
          </button>
        </div>
      ) : (
        <FilePreview projectId={projectId} path={file.path} local={file.kind === "local" ? { threadId } : undefined} onClose={onClose} />
      )}
    </dialog>
  );
}

function ThreadLink({ projectId, threadId, children }: { projectId: string; threadId: string; children: ReactNode }) {
  return (
    <Link
      to="/projects/$projectId/threads/$threadId"
      params={{ projectId, threadId }}
      className="inline-flex items-baseline gap-1 rounded-md border border-line bg-raised px-1.5 font-medium text-fg no-underline transition-colors hover:border-edge"
    >
      <MessagesSquare size={13} className="flex-none self-center text-subtle" aria-hidden="true" />
      {children}
    </Link>
  );
}

function CodeBlock({ lang, children }: { lang?: string; children: string }) {
  const lines = useCodeLines(children, lang ? fenceLanguage(lang) : undefined);
  return (
    <div className="overflow-hidden rounded-lg border border-line bg-rail">
      <div className="flex h-8 items-center border-b border-line pl-3 pr-1 font-mono text-[11px] text-subtle">
        {lang ?? "text"}
        <CopyButton text={children} className="ml-auto" />
      </div>
      <pre className="overflow-x-auto p-3 font-mono text-xs leading-relaxed text-body">
        <code>
          {lines
            ? lines.map((line, i) => (
                <Fragment key={i}>
                  {i > 0 && "\n"}
                  <CodeTokens line={line} />
                </Fragment>
              ))
            : children}
        </code>
      </pre>
    </div>
  );
}

export function CopyButton({ text, className = "", label }: { text: string; className?: string; label?: string }): ReactNode {
  const t = useT();
  const [copied, setCopied] = useState(false);
  label ??= t("common.copy");
  return (
    <button
      type="button"
      aria-label={copied ? t("common.copied") : label}
      title={copied ? t("common.copied") : label}
      onClick={async () => {
        await navigator.clipboard.writeText(text);
        setCopied(true);
        setTimeout(() => setCopied(false), 1500);
      }}
      className={`flex size-7 items-center justify-center rounded-md text-subtle hover:bg-hover hover:text-fg ${className}`}
    >
      {copied ? <Check size={14} aria-hidden="true" /> : <Copy size={14} aria-hidden="true" />}
    </button>
  );
}
