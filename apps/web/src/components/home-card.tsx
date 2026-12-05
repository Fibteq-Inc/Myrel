import { contextParts, type HomeCardGroup } from "@myrel/client";
import { useT } from "@myrel/i18n/react";
import type { HomeCard } from "@myrel/protocol";
import { useRouter } from "@tanstack/react-router";
import { useId, useMemo, useState } from "react";
import Markdown, { type Components } from "react-markdown";
import remarkGfm from "remark-gfm";
import { AnsweredLine, QuestionCard } from "./chat/decision-card";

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

/**
 * The questions of one message waiting on the person, as a thread's quick window shows them: why the
 * agent asks (its text, commands included), then the current question with its options, answered in
 * turn. A tap answers that question alone; it shows as sent at once, the next one comes up, and the
 * card leaves the list once the projects say nothing waits. The window says where it is and has a box
 * for the person's own words, so neither shows here.
 */
export function HomeCardView({ group, onPick }: { group: HomeCardGroup; onPick: (card: HomeCard, label: string) => Promise<unknown> }) {
  const titleId = useId();
  // Answers sent from here, by question, before the list is asked again.
  const [sent, setSent] = useState<Record<number, string>>({});
  const first = group.cards[0]!;
  const current = group.cards.find((c) => sent[c.card] === undefined);
  const choose = (card: HomeCard, label: string) => {
    if (sent[card.card] !== undefined) return;
    setSent((was) => ({ ...was, [card.card]: label }));
    // A refused answer opens the question again; the error shows under the list.
    onPick(card, label).catch(() =>
      setSent((was) => {
        const { [card.card]: _, ...rest } = was;
        return rest;
      }),
    );
  };
  const answered = group.cards.flatMap((c) =>
    sent[c.card] === undefined ? [] : [<AnsweredLine key={c.card} decision={c.decision} answer={sent[c.card]!} />],
  );
  if (!current) {
    return (
      <li className="flex flex-col overflow-hidden rounded-xl border border-line bg-raised">
        <div className="flex flex-col gap-2.5 px-3.5 py-3">{answered}</div>
      </li>
    );
  }
  const open = new Set(group.cards.filter((c) => sent[c.card] === undefined).map((c) => c.card));
  return (
    <li>
      <QuestionCard
        key={current.card}
        decision={current.decision}
        titleId={titleId}
        waiting={false}
        lead={<CardContext context={first.context} />}
        steps={{
          current: current.card,
          questions: Array.from({ length: group.total }, (_, i) => group.cards.find((c) => c.card === i)?.decision.question ?? ""),
          done: Array.from({ length: group.total }, (_, i) => !open.has(i)),
        }}
        answered={answered.length > 0 ? answered : undefined}
        onPick={(label) => choose(current, label)}
      />
    </li>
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
