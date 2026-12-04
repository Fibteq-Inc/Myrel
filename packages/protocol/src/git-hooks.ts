/**
 * Every commit an agent makes in a thread's run carries the thread's link as a git trailer
 * (`Myrel-Thread: https://…/projects/p/threads/t`), so the code on GitHub says which thread wrote it.
 * Only project members can open the link.
 *
 * For the run alone, git is pointed at a folder of hooks of Myrel's (core.hooksPath, through
 * GIT_CONFIG_PARAMETERS). Each one is GIT_HOOK_SCRIPT: prepare-commit-msg adds the trailer (it runs for
 * `git commit -m` and `--no-verify` too), then every hook runs the repository's own hook of the same
 * name, from wherever the repository, the person or the system set hooks to be (husky's core.hooksPath,
 * .git/hooks). The person's git settings are not changed. Used by myrel-runner and the cloud sandbox.
 */

export const THREAD_TRAILER = "Myrel-Thread";

/** The variable that holds the thread's link for the hooks. */
export const THREAD_URL_VAR = "MYREL_THREAD_URL";

/** The hooks git may run on the client side (githooks(5)); each gets GIT_HOOK_SCRIPT. */
export const GIT_HOOK_NAMES = [
  "applypatch-msg",
  "pre-applypatch",
  "post-applypatch",
  "pre-commit",
  "pre-merge-commit",
  "prepare-commit-msg",
  "commit-msg",
  "post-commit",
  "pre-rebase",
  "post-checkout",
  "post-merge",
  "pre-push",
  "pre-receive",
  "update",
  "proc-receive",
  "post-receive",
  "post-update",
  "reference-transaction",
  "push-to-checkout",
  "pre-auto-gc",
  "post-rewrite",
  "sendemail-validate",
  "post-index-change",
  "p4-changelist",
  "p4-prepare-changelist",
  "p4-post-changelist",
  "p4-pre-submit",
] as const;

/**
 * One hook, POSIX sh. The repository's own hooks folder is read from the config files themselves
 * (--local, --global, --system), which leave out the run's GIT_CONFIG_PARAMETERS that point here.
 */
export const GIT_HOOK_SCRIPT = `#!/bin/sh
# Written by Myrel for a thread's run: adds the thread's link to each commit as a
# ${THREAD_TRAILER} trailer, then runs the repository's own hook of the same name.
name=\${0##*/}
if [ "$name" = prepare-commit-msg ] && [ -n "\${${THREAD_URL_VAR}:-}" ] && [ -f "$1" ]; then
  git interpret-trailers --in-place --if-exists addIfDifferent --trailer "${THREAD_TRAILER}: $${THREAD_URL_VAR}" "$1" || :
fi
dir=$(git config --local --type=path --get core.hooksPath 2>/dev/null) ||
  dir=$(git config --global --type=path --get core.hooksPath 2>/dev/null) ||
  dir=$(git config --system --type=path --get core.hooksPath 2>/dev/null) ||
  dir="$(git rev-parse --git-common-dir 2>/dev/null)/hooks"
own="$dir/$name"
[ -f "$own" ] && [ -x "$own" ] || exit 0
[ "$(cd "\${0%/*}" && pwd -P)" = "$(cd "$dir" 2>/dev/null && pwd -P)" ] && exit 0
exec "$own" "$@"
`;

/** The thread's page, for the trailer. */
export function threadPageUrl(origin: string, projectId: string, threadId: string): string {
  let end = origin.length;
  while (end > 0 && origin[end - 1] === "/") end--;
  return `${origin.slice(0, end)}/projects/${projectId}/threads/${threadId}`;
}
