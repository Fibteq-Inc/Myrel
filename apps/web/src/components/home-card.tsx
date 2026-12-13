import { contextParts } from "@myrel/client";
import { useRouter } from "@tanstack/react-router";
import { useMemo } from "react";
import Markdown, { type Components } from "react-markdown";
import remarkGfm from "remark-gfm";

/**
 * The home coordinator's Markdown. Its links lead into the person's projects (/projects/…), opened here
 * without reloading the page; anything else opens in a new tab.
 */
export function HomeMarkdown({ body }: { body: string }) {
  const router = useRouter();
  const components: Components = {
    a: ({ href, children }) => {
      if (href?.startsWith("/projects/")) {
        return (
          <a
            href={href}
            onClick={(e) => {
              if (e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return;
              e.preventDefault();
              router.history.push(href);
            }}
          >
            {children}
          </a>
        );
      }
      return (
        <a href={href} target="_blank" rel="noreferrer">
          {children}
        </a>
      );
    },
  };
  return (
    <div className="prose-myrel">
      <Markdown remarkPlugins={[remarkGfm]} components={components}>
        {body}
      </Markdown>
    </div>
  );
}

/** Why the agent asks, short: its prose in two lines at most, commands as code. */
export function CardContext({ context }: { context: string }) {
  const parts = useMemo(() => contextParts(context).slice(0, 4), [context]);
  if (parts.length === 0) return null;
  return (
    <div className="flex flex-col gap-1.5">
      {parts.map((part, i) =>
        part.kind === "code" ? (
          <pre key={i} className="overflow-hidden whitespace-pre-wrap break-all rounded-md border border-line bg-console px-2.5 py-1.5 font-mono text-[12.5px] leading-snug text-fg">
            {part.text}
            {part.more && "\n…"}
          </pre>
        ) : (
          <p key={i} title={part.text} className="line-clamp-2 break-words text-[13px] leading-snug text-body">
            {part.text}
          </p>
        ),
      )}
    </div>
  );
}
