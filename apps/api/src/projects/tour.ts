import { type StartTourInput, TOUR_LIMITS } from "@myrel/protocol";

/** Where the project keeps the answer to the offer (ProjectAgent storage); missing: nobody answered yet. */
export const TOUR_KEY = "tour";
export type TourAnswer = { state: "started"; threadId: string } | { state: "dismissed" };

/** The person's own message that opens the thread; its words set the thread's language. */
export const TOUR_ASK: Record<StartTourInput["language"], { title: string; body: string }> = {
  en: {
    title: "Get to know the project",
    body: "Get to know this project: read the code, then suggest instructions, a few memory notes and useful routines. Don't change any code.",
  },
  tr: {
    title: "Projeyi tanıma",
    body: "Bu projeyi tanı: kodu oku, sonra talimat taslağı, birkaç hafıza notu ve işe yarar rutinler öner. Kodda hiçbir şey değiştirme.",
  },
};

/** As many cards as the thread may have waiting at once: everything it proposes, each on its own. */
export const TOUR_CARDS = 1 + TOUR_LIMITS.notes + TOUR_LIMITS.routines;

/** What a thread that gets to know the project saves only through a person's card, whatever it read. */
export const TOUR_ASKS = new Set(["memory_write", "memory_delete", "create_routine", "update_routine", "delete_routine", "set_routine_paused"]);

/** What it has no use for: it only reads and proposes. */
export const TOUR_WITHHELD = new Set([
  "write_file",
  "file_upload_url",
  "open_pull_request",
  "open_issues",
  "comment_on_issue",
  "update_issue",
  "link_pull_request",
]);

/** What the thread's agent is asked to do. */
export const TOUR_BRIEF = `Get to know this project and propose how Myrel should work in it. The person started this from the card in the project chat, so do not ask whether to begin.

Only read. Do not edit, create or delete files, do not commit, push or open anything, and do not install packages or run builds, tests or scripts. Reading files, searching and git log are enough. If no repository or folder is reachable, say so in one reply and stop.

Read first: the README, AGENTS.md, CLAUDE.md and CONTRIBUTING, the package manifests, how tests and checks run, the CI workflows, the folder structure, and the last 50 or so commit messages. Look into the code only where these leave a question open. Never copy secrets, tokens or .env values into anything.

Then propose, in the language of the person's message. Each tool call below is put to the person on a card of its own and saved only if they allow it, so call each once and do not ask first:
1. change_instructions, once, with find empty: a short draft (at most about fifteen lines) of rules every task should follow, such as the language of texts, branch and commit habits, what to run before a pull request. Leave out everything AGENTS.md or CLAUDE.md already says, since agents read those anyway. If nothing is left to add, skip it and say so.
2. memory_write, at most ${TOUR_LIMITS.notes} times: lasting facts and decisions with their reasons that a later agent would otherwise have to find out again. Not what a glance at the code shows, no status, no guesses. Do not write the MEMORY index.
3. create_routine, at most ${TOUR_LIMITS.routines} times: only what clearly helps this project, for example a weekly look at dependency updates, or a look at failing CI on the main branch. Use target "project_chat", so each run is an ask of its own. None is a fine answer.

Fewer, well-founded proposals are better than filling the limits. Finish with one short reply: what the project is in a sentence or two, what waits on the cards, and anything you could not tell and would like to know. Do not resolve the thread.`;
