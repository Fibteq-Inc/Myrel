import { useT } from "@myrel/i18n/react";
import { CLI_NAMES, type CliUpdateState, type Runner, type RunnerCli } from "@myrel/protocol";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Check, LoaderCircle } from "lucide-react";
import { api, runnersQuery } from "../lib/api";
import { cn, errorMessage, GhostButton } from "../lib/ui";

/** Whether a CLI's update is under way, so the Devices list is refreshed often. */
export function cliUpdating(update: CliUpdateState | undefined): boolean {
  return update?.state === "waiting" || update?.state === "updating";
}

/** "2.1.308 (Claude Code)" → "2.1.308"; null stays null. */
function short(version: string | null | undefined): string {
  return version?.match(/\d+\.\d+(?:\.\d+)?(?:[-+][\w.]+)?/)?.[0] ?? version ?? "?";
}

/**
 * A CLI's update in its row on the Devices page (CliList's `extra`): an Update button that runs the
 * CLI's own update command on the computer, after its running tasks, and a line under the name on how
 * it goes. Two grid cells: the button (or nothing) and the line.
 */
export function CliUpdate({ runner, cli }: { runner: Runner; cli: RunnerCli }) {
  const t = useT();
  const queryClient = useQueryClient();
  const start = useMutation({
    mutationFn: () => api.updateRunnerCli(runner.id, cli.id),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: runnersQuery.queryKey }),
  });
  // A runner from before this feature: its own update banner asks for an update first.
  if (!runner.features.includes("cli-update")) return null;
  const update = cli.update;
  const busy = cliUpdating(update) || start.isPending;
  const remoteOff = runner.settings?.remote === false;

  let line: { text: string; tone: "busy" | "ok" | "muted" | "bad"; detail?: string } | null = null;
  if (!cli.updatable) line = { text: t("cliUpdate.none"), tone: "muted" };
  else if (update?.state === "waiting") line = { text: t("cliUpdate.waiting", { count: update.running ?? 1 }), tone: "busy" };
  else if (update?.state === "updating") line = { text: t("cliUpdate.updating"), tone: "busy" };
  else if (update?.state === "updated") line = { text: t("cliUpdate.updated", { from: short(update.from), to: short(update.to) }), tone: "ok" };
  else if (update?.state === "current") line = { text: t("cliUpdate.current"), tone: "muted", ...(update.message && { detail: update.message }) };
  else if (update?.state === "failed") line = { text: t("cliUpdate.failed", { message: update.message ?? "" }), tone: "bad" };
  const error = start.error ? errorMessage(start.error, t) : null;

  return (
    <>
      {cli.updatable && runner.online && !busy ? (
        <GhostButton
          type="button"
          className="h-7 justify-self-end px-2.5 text-xs"
          aria-label={t("cliUpdate.updateLabel", { name: CLI_NAMES[cli.id] })}
          disabled={remoteOff}
          title={remoteOff ? t("cliUpdate.remoteOff") : undefined}
          onClick={() => start.mutate()}
        >
          {update?.state === "failed" ? t("cliUpdate.retry") : t("cliUpdate.update")}
        </GhostButton>
      ) : (
        <span aria-hidden="true" />
      )}
      {(line || error) && (
        <span className="col-span-3 col-start-2 flex min-w-0 flex-col gap-0.5" role="status">
          {line && (
            <span
              className={cn(
                "flex min-w-0 items-center gap-1.5 text-xs",
                line.tone === "bad" ? "text-bad" : line.tone === "ok" ? "text-ok" : line.tone === "busy" ? "text-muted" : "text-subtle",
              )}
            >
              {line.tone === "busy" && <LoaderCircle size={12} className="flex-none animate-spin motion-reduce:animate-none" aria-hidden="true" />}
              {line.tone === "ok" && <Check size={12} className="flex-none" aria-hidden="true" />}
              <span className={cn("min-w-0", line.tone === "bad" ? "break-words" : "truncate")}>{line.text}</span>
            </span>
          )}
          {line?.detail && <span className="truncate font-mono text-[11.5px] text-subtle" title={line.detail}>{line.detail}</span>}
          {error && <span className="text-xs text-bad">{error}</span>}
        </span>
      )}
    </>
  );
}
