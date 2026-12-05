import { MAX_FORWARD_TEXT, ProjectId, type Project, ThreadId } from "@myrel/protocol";
import { z } from "zod";
import { type Tool, tool } from "../llm";
import type { HomeNotification } from "./prompt";
import type { HomeProjectView, HomeThreadView } from "./view";

/** What the home coordinator's tools act on, for one person. Every project lookup is limited to their memberships. */
export type HomeHost = {
  /** The person's projects, as the turn's prompt listed them. */
  projects(): Project[];
  view(projectId: string): Promise<HomeProjectView | null>;
  thread(projectId: string, threadId: string): Promise<HomeThreadView | null>;
  notifications(since: string | null): Promise<HomeNotification[]>;
  reply(text: string): void;
  forward(project: Project, text: string): void;
};

/** Read tools are safe to repeat; replying and forwarding count as the turn's answer. */
export const HOME_ANSWER_TOOLS = new Set(["reply", "propose_forward"]);

export function homeTools(host: HomeHost): Tool[] {
  const project = (id: string) => host.projects().find((p) => p.id === id) ?? null;
  const notMember = "No such project among this person's projects. Use list_projects for their ids.";
  return [
    tool({
      name: "list_projects",
      description: "The person's projects with how many threads work and wait in each, and the threads the home page lists.",
      input: z.object({}),
      run: () =>
        JSON.stringify(
          host.projects().map((p) => ({
            projectId: p.id,
            name: p.name,
            role: p.role,
            working: p.activity?.working ?? 0,
            waiting: p.activity?.waiting ?? 0,
            lastActivityAt: p.lastActivityAt,
            threads: [...(p.live ?? []), ...(p.replied ?? [])].map((t) => ({ threadId: t.id, title: t.title, state: t.state, needs: t.needs, cards: t.cards, step: t.step, progress: t.progress })),
          })),
        ),
    }),
    tool({
      name: "get_project",
      description:
        "One project in detail: its open threads (status, plan step, the start of the agent's newest reply, open pull requests with CI), threads finished this week, its standing goal and newest chat lines.",
      input: z.object({ projectId: ProjectId }),
      run: async ({ projectId }) => {
        if (!project(projectId)) return notMember;
        const view = await host.view(projectId);
        return view ? JSON.stringify(view) : notMember;
      },
    }),
    tool({
      name: "get_thread",
      description: "One thread's newest messages and the questions still open on its cards.",
      input: z.object({ projectId: ProjectId, threadId: ThreadId }),
      run: async ({ projectId, threadId }) => {
        if (!project(projectId)) return notMember;
        const thread = await host.thread(projectId, threadId);
        return thread ? JSON.stringify(thread) : "No such thread in that project.";
      },
    }),
    tool({
      name: "recent_activity",
      description: "What happened in the person's projects since a time (threads that finished, asked for a decision, got blocked or failed), newest first.",
      input: z.object({ since: z.iso.datetime().optional().describe("ISO time; leave out for the latest") }),
      run: async ({ since }) => JSON.stringify(await host.notifications(since ?? null)),
    }),
    tool({
      name: "propose_forward",
      description:
        "Propose sending work to one of the person's projects: a card under your reply with the project and the text. Nothing is sent until the person taps Send; then the text goes to that project's chat as their own message. Write the text as they would ask it there, complete on its own.",
      input: z.object({ projectId: ProjectId, text: z.string().trim().min(1).max(MAX_FORWARD_TEXT) }),
      run: ({ projectId, text }) => {
        const target = project(projectId);
        if (!target) return notMember;
        host.forward(target, text);
        return `A forward card to ${target.name} is under your reply. It is sent only when the person taps Send.`;
      },
    }),
    tool({
      name: "reply",
      description: "Your answer in the home chat, in Markdown. The only way the person hears from you.",
      input: z.object({ text: z.string().trim().min(1).max(8000) }),
      run: ({ text }) => {
        host.reply(text);
        return "Sent.";
      },
    }),
  ];
}
