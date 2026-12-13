import type { MessageKey } from "@myrel/i18n";
import { useT } from "@myrel/i18n/react";
import type { Runner, RunnerPairingCode } from "@myrel/protocol";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { createFileRoute, useBlocker } from "@tanstack/react-router";
import { ChevronLeft, Folder, FolderPlus, MonitorSmartphone, Plus, Trash2, X } from "lucide-react";
import { useEffect, useState } from "react";
import { ClaudeAccounts } from "../../components/claude-accounts";
import { CliUpdate, cliUpdating } from "../../components/cli-update";
import { FolderPicker, folderPickerBlocker } from "../../components/folder-picker";
import { NavToggle } from "../../components/shell/shell";
import { RunnerSettingsPanel, RunnerUpdate, updating } from "../../components/runner-settings";
import {
  BrowserNotice,
  CliLimitsList,
  CliList,
  FlagPill,
  lastSeen,
  OnlineDot,
  PairingSteps,
  RunnerIcon,
  runnerFlags,
  RunnerUsage,
  usageSummary,
} from "../../components/runners";
import { ThisComputer } from "../../components/this-computer";
import { useConfirm } from "../../components/ui/confirm";
import { api, runnerListQuery, runnersQuery, server } from "../../lib/api";
import { useFormat } from "../../lib/format";
import { Button, cn, errorMessage, GhostButton, IconButton } from "../../lib/ui";

export const Route = createFileRoute("/_app/devices")({
  component: DevicesPage,
});

type Tab = "overview" | "clis" | "folders" | "settings";
const TABS: { id: Tab; label: MessageKey }[] = [
  { id: "overview", label: "devices.tab.overview" },
  { id: "clis", label: "devices.tab.clis" },
  { id: "folders", label: "devices.tab.folders" },
  { id: "settings", label: "devices.tab.settings" },
];

/**
 * The person's computers: a short list on the left, each with what needs a look (a limit, memory, an
 * update), and the picked computer's details on the right in tabs. On a phone the list comes first
 * and a computer opens in its place.
 */
function DevicesPage() {
  const t = useT();
  const confirm = useConfirm();
  const queryClient = useQueryClient();
  const [pairing, setPairing] = useState<RunnerPairingCode | null>(null);
  const [pairedBefore, setPairedBefore] = useState<Set<string>>(new Set());
  const [selectedId, setSelectedId] = useState<string | null>(null);
  // Narrow screens show the list or one computer, not both.
  const [detailOpen, setDetailOpen] = useState(false);
  const [tab, setTab] = useState<Tab>("overview");
  const [settingsDirty, setSettingsDirty] = useState(false);
  // While the pairing steps are open, watch for the new computer to appear; during an update, for how it goes.
  const { data, isPending } = useQuery({
    ...runnerListQuery,
    refetchInterval: (query) => (pairing || query.state.data?.runners.some((r) => updating(r) || r.clis.some((c) => cliUpdating(c.update))) ? 3000 : 15_000),
  });
  const runners = data?.runners ?? [];
  const latest = data?.latestVersion ?? null;
  const newRunner = pairing ? runners.find((r) => !pairedBefore.has(r.id)) : undefined;
  const selected = runners.find((r) => r.id === selectedId) ?? runners[0];

  const confirmDiscard = async () =>
    !settingsDirty ||
    confirm({
      title: t("claudeAccounts.discardTitle"),
      body: t("claudeAccounts.discardBody"),
      action: t("claudeAccounts.discard"),
      danger: true,
    });
  useBlocker({
    shouldBlockFn: async () => {
      if (!settingsDirty) return false;
      const discard = await confirmDiscard();
      if (discard) setSettingsDirty(false);
      return !discard;
    },
    enableBeforeUnload: () => settingsDirty,
  });
  const changeTab = async (next: Tab) => {
    if (next === tab) return;
    if (tab === "clis" && !(await confirmDiscard())) return;
    setSettingsDirty(false);
    setTab(next);
  };

  // A computer that just paired is the one to add folders to.
  useEffect(() => {
    if (!newRunner) return;
    void confirmDiscard().then((discard) => {
      if (!discard) return;
      setSettingsDirty(false);
      setSelectedId(newRunner.id);
      setTab("folders");
    });
  }, [newRunner?.id]);

  const createCode = useMutation({
    mutationFn: () => api.createPairingCode(),
    onSuccess: (code) => {
      setPairedBefore(new Set(runners.map((r) => r.id)));
      setPairing(code);
    },
  });

  const pick = async (id: string) => {
    if (id !== selected?.id && !(await confirmDiscard())) return;
    setSettingsDirty(false);
    setSelectedId(id);
    setDetailOpen(true);
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <header className="flex h-14 flex-none items-center gap-3 border-b border-line px-4 sm:px-5">
        <NavToggle />
        <MonitorSmartphone size={17} className="text-muted" aria-hidden="true" />
        <h1 className="min-w-0 flex-1 truncate text-[15px] font-semibold">{t("devices.title")}</h1>
        {!pairing && (
          <Button type="button" className="h-8 px-3 text-[13px]" onClick={() => createCode.mutate()} disabled={createCode.isPending}>
            <Plus size={15} aria-hidden="true" />
            {t("devices.connect")}
          </Button>
        )}
      </header>

      <main className="flex-1 overflow-y-auto">
        <div className="mx-auto flex w-full max-w-[1600px] flex-col gap-5 px-4 py-6 sm:px-6 lg:px-8">
          {createCode.error && <p className="text-sm text-bad">{errorMessage(createCode.error, t)}</p>}

          {(pairing || (!isPending && runners.length === 0)) && <p className="max-w-[72ch] text-body">{t("devices.intro")}</p>}

          {pairing && (
            <section className="rounded-xl border border-edge bg-raised p-5" aria-label={t("devices.connect")}>
              <div className="mb-4 flex items-center gap-2">
                <h2 className="font-semibold">{t("devices.connect")}</h2>
                <span className="ml-2 rounded-md bg-accent-soft px-2 py-0.5 font-mono text-[13px] tracking-wider text-accent">
                  {pairing.code}
                </span>
                <IconButton type="button" aria-label={t("devices.close")} className="ml-auto size-8" onClick={() => setPairing(null)}>
                  <X size={16} />
                </IconButton>
              </div>
              {newRunner ? (
                <div className="flex items-center gap-3 rounded-lg border border-ok-line bg-ok-soft px-3.5 py-3">
                  <OnlineDot online={newRunner.online} />
                  <span className="min-w-0 flex-1">
                    {newRunner.online
                      ? t("devices.pairedOnline", { name: newRunner.name })
                      : t("devices.pairedOffline", { name: newRunner.name })}
                  </span>
                  <GhostButton type="button" onClick={() => setPairing(null)}>
                    {t("devices.done")}
                  </GhostButton>
                </div>
              ) : (
                <PairingSteps pairing={pairing} server={server || location.origin} />
              )}
            </section>
          )}

          <ThisComputer />

          {isPending ? null : !selected ? (
            <p className="rounded-xl border border-dashed border-edge px-4 py-6 text-center text-[13px] text-subtle">{t("devices.empty")}</p>
          ) : (
            <div className="grid items-start gap-4 md:grid-cols-[minmax(0,17.5rem)_minmax(0,1fr)] 2xl:grid-cols-[minmax(0,20rem)_minmax(0,1fr)]">
              <nav aria-label={t("devices.yours")} className={cn("flex-col gap-1", detailOpen ? "hidden md:flex" : "flex")}>
                <h2 className="mb-1 px-1 text-xs text-subtle">{t("devices.yours")}</h2>
                <ul className="flex flex-col gap-1">
                  {runners.map((r) => (
                    <li key={r.id}>
                      <RunnerListItem runner={r} latest={latest} current={r.id === selected.id} onPick={() => pick(r.id)} />
                    </li>
                  ))}
                </ul>
              </nav>
              <RunnerDetail
                key={selected.id}
                runner={selected}
                latest={latest}
                tab={tab}
                onTab={(next) => void changeTab(next)}
                onSettingsDirty={setSettingsDirty}
                className={detailOpen ? "flex" : "hidden md:flex"}
                onBack={() => setDetailOpen(false)}
                onRemoved={() => {
                  setSettingsDirty(false);
                  setSelectedId(null);
                  setDetailOpen(false);
                  setTab("overview");
                  return queryClient.invalidateQueries({ queryKey: runnersQuery.queryKey });
                }}
              />
            </div>
          )}
        </div>
      </main>
    </div>
  );
}

/** A computer in the list: its name, how it is doing in one line, and what needs a look. */
function RunnerListItem({ runner, latest, current, onPick }: { runner: Runner; latest: string | null; current: boolean; onPick: () => void }) {
  const t = useT();
  const format = useFormat();
  const flags = runnerFlags(runner, latest, t);
  const status = runner.online && runner.stats ? usageSummary(runner.stats, t, format) : lastSeen(runner, t);
  return (
    <button
      type="button"
      aria-current={current ? "true" : undefined}
      onClick={onPick}
      className={cn(
        "flex w-full items-start gap-3 rounded-xl border px-3 py-2.5 text-left",
        current ? "border-edge bg-raised" : "border-transparent hover:bg-hover",
      )}
    >
      <span className="flex size-8 flex-none items-center justify-center rounded-lg border border-edge bg-panel text-muted">
        <RunnerIcon runner={runner} size={16} />
      </span>
      <span className="min-w-0 flex-1">
        <span className="block truncate text-[13.5px] font-medium">{runner.name}</span>
        <span className="flex items-center gap-1.5 text-xs text-subtle">
          <OnlineDot online={runner.online} />
          <span className="truncate tabular-nums">{status}</span>
        </span>
        {flags.length > 0 && (
          <span className="mt-1.5 flex flex-wrap gap-1">
            {flags.map((f) => (
              <FlagPill key={f.key} flag={f} />
            ))}
          </span>
        )}
      </span>
    </button>
  );
}

function RunnerDetail({
  runner,
  latest,
  tab,
  onTab,
  onSettingsDirty,
  className,
  onBack,
  onRemoved,
}: {
  runner: Runner;
  latest: string | null;
  tab: Tab;
  onTab: (tab: Tab) => void;
  onSettingsDirty: (dirty: boolean) => void;
  className: string;
  onBack: () => void;
  onRemoved: () => void;
}) {
  const t = useT();
  const counts: Partial<Record<Tab, number>> = { clis: runner.clis.length, folders: runner.folders.length };
  return (
    <section aria-label={runner.name} className={cn("min-w-0 flex-col overflow-hidden rounded-xl border border-line bg-raised", className)}>
      <div className="flex items-center gap-3 px-4 pb-3 pt-4">
        <IconButton type="button" aria-label={t("devices.back")} className="-ml-1.5 md:hidden" onClick={onBack}>
          <ChevronLeft size={18} />
        </IconButton>
        <span className="flex size-9 flex-none items-center justify-center rounded-lg border border-edge bg-panel text-muted">
          <RunnerIcon runner={runner} />
        </span>
        <span className="min-w-0 flex-1">
          <span className="block truncate font-semibold">{runner.name}</span>
          <span className="flex items-center gap-1.5 text-xs text-subtle">
            <OnlineDot online={runner.online} />
            <span className="truncate">
              {lastSeen(runner, t)}
              {runner.version && ` · myrel-runner ${runner.version}`}
            </span>
          </span>
        </span>
      </div>
      <div className="flex flex-col gap-2 px-4 empty:hidden">
        <RunnerUpdate runner={runner} latest={latest} />
        <BrowserNotice runner={runner} />
      </div>
      <div role="tablist" aria-label={runner.name} className="mt-2 flex gap-1 overflow-x-auto border-b border-line px-3">
        {TABS.map((item) => (
          <button
            key={item.id}
            type="button"
            role="tab"
            id={`runner-tab-${item.id}`}
            aria-selected={tab === item.id}
            aria-controls="runner-tabpanel"
            onClick={() => onTab(item.id)}
            className={cn(
              "-mb-px flex h-10 flex-none items-center gap-1.5 border-b-2 px-2.5 text-[13px]",
              tab === item.id ? "border-accent text-fg" : "border-transparent text-muted hover:text-fg",
            )}
          >
            {t(item.label)}
            {counts[item.id] !== undefined && <span className="text-xs tabular-nums text-subtle">{counts[item.id]}</span>}
          </button>
        ))}
      </div>
      <div role="tabpanel" id="runner-tabpanel" aria-labelledby={`runner-tab-${tab}`} className="flex flex-col gap-5 p-4">
        {tab === "overview" && <Overview runner={runner} />}
        {tab === "clis" && (
          <>
            <CliList runner={runner} extra={(cli) => <CliUpdate runner={runner} cli={cli} />} />
            <ClaudeAccounts runner={runner} onSettingsDirty={onSettingsDirty} />
          </>
        )}
        {tab === "folders" && <Folders runner={runner} />}
        {tab === "settings" && (
          <>
            <RunnerSettingsPanel runner={runner} />
            <RemoveRunner runner={runner} onRemoved={onRemoved} />
          </>
        )}
      </div>
    </section>
  );
}

/** How busy the computer is and its CLIs' limits; while it is away, only that it is. */
function Overview({ runner }: { runner: Runner }) {
  const t = useT();
  if (!runner.online) {
    return (
      <p className="rounded-lg border border-dashed border-edge px-4 py-5 text-[13px] text-muted">
        {runner.version ? t("devices.offlineBody") : t("runners.notConnectedYet")}
      </p>
    );
  }
  return (
    <>
      <RunnerUsage runner={runner} />
      <CliLimitsList runner={runner} />
      {runner.clis.length === 0 && <p className="text-[13px] text-subtle">{t("runners.noCli")}</p>}
    </>
  );
}

function Folders({ runner }: { runner: Runner }) {
  const t = useT();
  const queryClient = useQueryClient();
  const [adding, setAdding] = useState(false);
  const unshare = useMutation({
    mutationFn: (path: string) => api.unshareRunnerFolder(runner.id, path),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: runnersQuery.queryKey }),
  });
  const blocker = folderPickerBlocker(runner, t);
  return (
    <div className="flex flex-col gap-1">
      <div className="flex items-center gap-2">
        <h3 className="text-xs text-subtle">{t("devices.sharedFolders")}</h3>
        {!adding && (
          <GhostButton
            type="button"
            className="ml-auto h-7 px-2 text-xs"
            disabled={Boolean(blocker)}
            title={blocker ?? undefined}
            onClick={() => setAdding(true)}
          >
            <FolderPlus size={14} aria-hidden="true" />
            {t("devices.addFolder")}
          </GhostButton>
        )}
      </div>
      {runner.folders.length === 0 && !adding && <p className="text-[13px] text-subtle">{blocker ?? t("devices.noFolders")}</p>}
      {runner.folders.length > 0 && (
        <ul className="flex flex-col">
          {runner.folders.map((f) => (
            <li key={f.path} className="group flex items-center gap-2 rounded-md py-1 text-[13px] text-muted">
              <Folder size={14} className="flex-none text-subtle" aria-hidden="true" />
              <span className="min-w-0 flex-1 truncate font-mono text-[12.5px]" title={f.path}>
                {f.path}
              </span>
              {!blocker && (
                <IconButton
                  type="button"
                  aria-label={t("devices.stopSharingLabel", { path: f.path })}
                  title={t("devices.stopSharing")}
                  className="size-7 opacity-100 sm:opacity-0 sm:group-hover:opacity-100 sm:focus-visible:opacity-100"
                  disabled={unshare.isPending}
                  onClick={() => unshare.mutate(f.path)}
                >
                  <X size={14} />
                </IconButton>
              )}
            </li>
          ))}
        </ul>
      )}
      {adding && <FolderPicker runner={runner} className="mt-2" onShared={() => setAdding(false)} onCancel={() => setAdding(false)} />}
      {unshare.error && <p className="text-sm text-bad">{errorMessage(unshare.error, t)}</p>}
    </div>
  );
}

function RemoveRunner({ runner, onRemoved }: { runner: Runner; onRemoved: () => void }) {
  const t = useT();
  const confirm = useConfirm();
  const remove = useMutation({ mutationFn: () => api.removeRunner(runner.id), onSuccess: onRemoved });
  return (
    <div className="flex flex-col gap-2 border-t border-line pt-4">
      <div className="flex items-center gap-3">
        <span className="min-w-0 flex-1">
          <span className="block text-[13px] font-medium">{t("devices.removeTitle")}</span>
          <span className="mt-0.5 block text-xs text-subtle">{t("devices.removeBody")}</span>
        </span>
        <GhostButton
          type="button"
          aria-label={t("devices.removeLabel", { name: runner.name })}
          disabled={remove.isPending}
          onClick={async () => {
            const ok = await confirm({
              title: t("devices.removeLabel", { name: runner.name }),
              body: t("devices.removeBody"),
              action: t("devices.remove"),
              danger: true,
            });
            if (ok) remove.mutate();
          }}
        >
          <Trash2 size={14} aria-hidden="true" />
          {t("devices.remove")}
        </GhostButton>
      </div>
      {remove.error && <p className="text-sm text-bad">{errorMessage(remove.error, t)}</p>}
    </div>
  );
}
