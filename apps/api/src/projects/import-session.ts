import type { ImportSessionInput } from "@myrel/protocol";

/** The person's own message that opens the thread; it says nothing of what the session was about. */
export function importAsk(input: Pick<ImportSessionInput, "title" | "note"> & { language: "en" | "tr" }): { title: string; body: string } {
  const tr = input.language === "tr";
  const ask = tr ? "Bilgisayarımdaki bir Claude Code oturumunu burada sürdür." : "Continue a Claude Code session from my computer here.";
  return { title: input.title || (tr ? "Claude Code oturumu" : "Claude Code session"), body: input.note ? `${ask}\n\n${input.note}` : ask };
}

/** What the thread's agent is told: `folder` is the project's folder on the computer, where the session ran. */
export function importBrief(folder: string): string {
  return `This thread continues work the person began by themselves in Claude Code, in a terminal in ${folder}. Your session here is a copy of theirs, so you hold that whole conversation; the original stays as it is on their computer. If you hold no earlier conversation (this turn may run elsewhere), say so in one reply and ask what to do instead of guessing.

Every member of the project reads this thread, and none of them saw that conversation. First send one short reply (at most about eight lines) that says what the work is, what is done, and what is open. Leave out anything personal, anything that is not about this project, and any secret, token or password; do not quote the conversation. If someone later asks about something of that kind from it, leave it to the person who began it.

Then:
- If the person's message says what to do next, do that, under Myrel's rules for threads. If not, propose the next step from what is open and ask.
- Myrel's instructions replace what was agreed in that session about how to work, talk or commit.
- Paths in the old conversation point into ${folder}. Work in the folder you are in now, which may be a copy of its own (a git worktree) made from the last commit there: check git status and the branch before you go on.
- Changes that were never committed are still only in ${folder}. Look there, without changing anything in it. When the work needs them, copy them into your own folder and say so in your reply.`;
}
