import { chatCardAbove, conversationState, draftKey, projectChat, threadByCard, threadChildren, threadReplyCount } from "@myrel/client";
import { useT } from "@myrel/i18n/react";
import { type CliId, decisionState, type Message, waitingMessages } from "@myrel/protocol";
import { useQuery } from "@tanstack/react-query";
import { MessagesSquare, Target } from "lucide-react";
import { type ReactNode, useCallback, useRef, useState } from "react";
import { api, projectsQuery } from "../../lib/api";
import { useProjectContext } from "../../lib/project-context";
import { cn } from "../../lib/ui";
import { ArtifactCards } from "../artifacts";
import { AskCliPicker, OfferedClis, usePickableClis } from "./cli-picker";
import { Composer, type ComposerHandle, type SlashCommand } from "./composer";
import { GoalForm } from "./goal-form";
import { GoalBanner } from "./goal-banner";
import { ConversationFind, type FindSource, MESSAGE_ATTR } from "./find";
import { EarlierMessages, LaterMessages, useCardsAbove, useHistoryWindow } from "./history";
import { MessageView, Thinking } from "./message";
import { ScrollToEnd } from "./scroll-to-end";
import { ChatSkeleton } from "./skeleton";
import { StarterExamples, StarterList } from "./starter";
import { ThreadCard } from "./thread-card";
import { ComputerTip } from "./tips";
import { TourCard } from "./tour-card";
import { waitingAnchor } from "./waiting-cards";

const NONE: Message[] = [];

/** The project chat: everything said to the coordinator, with a card for each thread it opened. */
export function ProjectChat({ me, className = "" }: { me: string; className?: string }) {
  const t = useT();
  const { project, names, state, ready, send, emit, loadConversation } = useProjectContext();
  // Drawn once the first sync is done, so a long chat opens at its end instead of scrolling there as pages arrive.
  const chat = ready ? projectChat(state) : NONE;
  const history = useHistoryWindow(chat, {
    hasEarlier: ready && conversationState(state, null).hasEarlier,
    load: () => loadConversation(null, chat[0]?.seq),
  });
  const choose = useCallback(
    (messageId: string, card: number, label: string) => send(label, null, [], [], { messageId, card }),
    [send],
  );
  const roots = threadByCard(state);
  const checks = threadChildren(state);
  // Each card has its own answer; a tap on a card is shown on the card itself, not again as a bubble.
  const { answers, picks } = decisionState(chat);
  // Cards still waiting for people: a pill over the end of the chat leads to them, as in a thread.
  const waitingIds = waitingMessages(chat, answers);
  const waitingCards = new Set(waitingIds);
  const { data: projects } = useQuery(projectsQuery);
  const hasEarlier = ready && conversationState(state, null).hasEarlier;
  useCardsAbove(hasEarlier && chatCardAbove(projects?.find((p) => p.id === project.id), chat), chat[0]?.id, () => loadConversation(null, chat[0]?.seq));
  const thinking = !!state.active[""];
  const last = chat.at(-1);
  // The CLIs the next ask's thread may run with; each ask picks its own.
  const pickable = usePickableClis(project);
  const [clis, setClis] = useState<CliId[]>([]);
  const composer = useRef<ComposerHandle>(null);
  // The goal form takes the message box's place while open; what was typed in the box stays its draft.
  const [goalForm, setGoalForm] = useState<{ text: string } | null>(null);
  const commands: SlashCommand[] = [
    { name: "goal", description: t("goalForm.openTitle"), icon: <Target size={16} />, run: (text) => setGoalForm({ text }) },
  ];
  const asked = chat.length > 0;
  // The strip beside the chat and search inside it reach messages not loaded yet through the server.
  const find: FindSource = {
    key: `${project.id}:chat`,
    messages: chat,
    hasEarlier,
    history,
    loadPage: (before, since) => loadConversation(null, before, since),
    outline: () => api.conversationOutline(project.id, null),
    search: (query) => api.searchConversation(project.id, null, query),
    me,
    names,
  };

  return (
    <div className={cn("@container flex min-h-0 min-w-0 flex-1 flex-col", className)}>
      {asked && (
        <div className="flex justify-center px-4 pt-3 sm:px-6">
          <StarterList project={project} asked folded />
        </div>
      )}
      {state.goal && (
        <div className="mx-auto w-full max-w-[760px] px-4 pt-3 sm:px-6">
          <GoalBanner
            goal={state.goal}
            onStop={() => emit({ type: "goal.stop" })}
            onBudget={(budget) => emit({ type: "goal.budget", budget })}
            onCriterion={(criterion) => emit({ type: "goal.criterion", criterion })}
            onCheck={() => emit({ type: "goal.check" })}
            canEdit={state.goal.createdBy === me || project.role === "owner" || project.role === "admin"}
            canCommand={state.goal.createdBy === me}
          />
        </div>
      )}
      <ScrollToEnd
        last={last?.id}
        busy={thinking}
        mine={last?.authorKind === "user" && last.authorId === me}
        className="flex-1 overflow-y-auto"
        waiting={ready ? { ids: waitingIds, reveal: history.reveal } : undefined}
        detached={history.later ? history.toNewest : undefined}
        aside={ready && asked ? (scroller) => <ConversationFind source={find} scroller={scroller} /> : undefined}
      >
        {/* While loading, the placeholder sits at the bottom, where the newest messages will. */}
        <div className={cn("mx-auto flex w-full max-w-[760px] flex-col gap-7 px-4 py-7 sm:px-6", !ready && "h-full justify-end overflow-hidden")}>
          {!asked &&
            (ready ? (
              <EmptyChat>
                <TourCard project={project} />
                <StarterExamples onPick={(text, select) => composer.current?.fill(text, select)} />
                <StarterList project={project} asked={false} />
              </EmptyChat>
            ) : (
              <ChatSkeleton />
            ))}
          <EarlierMessages hidden={history.hidden} more={history.more} loading={history.loading} onShow={history.showEarlier} />
          {history.visible.map((m) => {
            const thread = roots.get(m.id);
            // A visual check's evaluator shows under the thread it checks, not as a line of its own here.
            if (thread?.parentId) return null;
            // A pick that opened a thread keeps its bubble, which carries the thread's card.
            if (picks.has(m.id) && !thread) return null;
            return (
              <div key={m.id} id={waitingCards.has(m.id) ? waitingAnchor(m.id) : undefined} {...{ [MESSAGE_ATTR]: m.id }} className="scroll-my-6 transition-shadow">
                <MessageView
                  message={m}
                  me={me}
                  names={names}
                  reactions={state.reactions[m.id]}
                  decision={{ answers: answers.get(m.id), onChoose: (label, card) => choose(m.id, card, label) }}
                  onEdit={(body) => emit({ type: "message.edit", messageId: m.id, body })}
                >
                  {m.artifacts?.length ? (
                    <ArtifactCards projectId={project.id} refs={m.artifacts} artifacts={state.artifacts} />
                  ) : null}
                  {m.clis?.length ? <OfferedClis clis={m.clis} /> : null}
                  {thread && (
                    <ThreadCard projectId={project.id} thread={thread} replies={threadReplyCount(state, thread.id)} checks={checks.get(thread.id)} />
                  )}
                </MessageView>
              </div>
            );
          })}
          <LaterMessages later={history.later} onShow={history.showLater} />
          {thinking && !history.later && <Thinking />}
          {ready && asked && !history.later && <TourCard project={project} />}
          {ready && asked && !history.later && <ComputerTip threads={Object.values(state.threads)} />}
        </div>
      </ScrollToEnd>

      <div className="mx-auto w-full max-w-[808px]">
        {/* Archived: read-only, as the banner above says. */}
        {project.archivedAt ? null : goalForm ? (
          <GoalForm
            projectId={project.id}
            initialText={goalForm.text}
            replaces={!!state.goal}
            // The CLI picked under the message box carries over: the goal's threads run with it.
            tools={pickable && <AskCliPicker pickable={pickable} value={clis} onChange={setClis} />}
            onClose={() => setGoalForm(null)}
            onSubmit={(goal) => {
              emit({ type: "goal.set", ...goal, ...(pickable && clis.length ? { clis } : {}) });
              setClis([]);
              setGoalForm(null);
            }}
          />
        ) : (
          <Composer
            placeholder={t("chat.placeholder")}
            onSend={(body, attachments) => {
              send(body, null, attachments, pickable ? clis : []);
              setClis([]);
            }}
            onUpload={(file) => api.upload(project.id, file.name, file)}
            tools={
              <>
                {pickable && <AskCliPicker pickable={pickable} value={clis} onChange={setClis} />}
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    setGoalForm({ text: "" });
                  }}
                  title={t("goalForm.openTitle")}
                  aria-label={t("goalForm.open")}
                  className="flex h-8 flex-none items-center gap-1.5 rounded-lg px-2 text-[13px] text-muted hover:bg-hover hover:text-fg"
                >
                  <Target size={16} aria-hidden="true" />
                  <span className="max-sm:hidden">{t("goalForm.open")}</span>
                </button>
              </>
            }
            autoFocus
            handle={composer}
            draftKey={draftKey(project.id)}
            commands={commands}
          />
        )}
      </div>
    </div>
  );
}

/** What an empty project chat says, with the example tasks and the starter list under it. */
function EmptyChat({ children }: { children: ReactNode }) {
  const t = useT();
  return (
    <div className="flex flex-col items-center gap-2 py-12 text-center sm:py-16">
      <span className="mb-2 flex size-12 items-center justify-center rounded-2xl border border-line bg-raised">
        <MessagesSquare size={22} className="text-muted" aria-hidden="true" />
      </span>
      <p className="text-base font-medium">{t("chat.emptyTitle")}</p>
      <p className="max-w-sm text-[13px] text-subtle">
        {t("chat.emptyBody")} {t("starter.try")}
      </p>
      <div className="mt-4 flex w-full flex-col gap-4">{children}</div>
    </div>
  );
}
