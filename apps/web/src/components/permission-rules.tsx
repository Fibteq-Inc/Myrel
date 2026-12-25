import { useT } from "@myrel/i18n/react";
import {
  MAX_PERMISSION_RULES,
  PERMISSION_ACTIONS,
  PERMISSION_TOOLS,
  type PermissionAction,
  type PermissionRule,
  type PermissionTool,
  permissionPatternError,
} from "@myrel/protocol";
import { ArrowDown, ArrowUp, Plus, Trash2 } from "lucide-react";
import { useEffect, useState } from "react";
import { Button, GhostButton, IconButton, Input } from "../lib/ui";
import { HowItWorks, Notice, Section, Select } from "./settings";

type Draft = { action: PermissionAction; tool: PermissionTool; pattern: string };

const PLACEHOLDER: Record<PermissionTool, string> = {
  bash: "git push *",
  edit: "infra/**",
  read: "~/.aws/**",
  mcp: "github.create_*",
  web: "*.example.com",
};

/**
 * The project's permission rules (ProjectSettings.permissionRules): one ordered list for the CLIs on
 * members' computers. Edited as a draft and saved as a whole; the last matching rule decides.
 */
export function PermissionRulesSection({
  rules,
  canManage,
  saving,
  onSave,
  status,
}: {
  rules: PermissionRule[];
  canManage: boolean;
  saving: boolean;
  onSave: (rules: Draft[]) => void;
  status?: React.ReactNode;
}) {
  const t = useT();
  const saved = JSON.stringify(rules);
  const [draft, setDraft] = useState<Draft[]>(rules);
  useEffect(() => setDraft(JSON.parse(saved) as Draft[]), [saved]);
  const changed = JSON.stringify(draft) !== saved;
  const errors = draft.map((r) => permissionPatternError(r.tool, r.pattern.trim()));
  const set = (i: number, next: Partial<Draft>) => setDraft((d) => d.map((r, j) => (j === i ? { ...r, ...next } : r)));
  const move = (i: number, by: number) =>
    setDraft((d) => {
      const next = [...d];
      const [rule] = next.splice(i, 1);
      next.splice(i + by, 0, rule!);
      return next;
    });

  return (
    <Section title={t("permissionRules.title")} description={t("permissionRules.description")}>
      {draft.length === 0 && <p className="text-[13px] text-subtle">{t("permissionRules.empty")}</p>}
      {draft.length > 0 && (
        <ol className="divide-y divide-line overflow-hidden rounded-xl border border-line bg-raised">
          {draft.map((rule, i) => (
            <li key={i} className="space-y-1.5 px-3 py-2.5">
              <div className="flex flex-wrap items-center gap-2">
                <Select
                  className="w-28"
                  aria-label={t("permissionRules.action")}
                  value={rule.action}
                  disabled={!canManage}
                  onChange={(e) => set(i, { action: e.target.value as PermissionAction })}
                >
                  {PERMISSION_ACTIONS.map((a) => (
                    <option key={a} value={a}>
                      {t(`permissionRules.action.${a}`)}
                    </option>
                  ))}
                </Select>
                <Select
                  className="w-36"
                  aria-label={t("permissionRules.tool")}
                  value={rule.tool}
                  disabled={!canManage}
                  onChange={(e) => set(i, { tool: e.target.value as PermissionTool })}
                >
                  {PERMISSION_TOOLS.map((tool) => (
                    <option key={tool} value={tool}>
                      {t(`permissionRules.tool.${tool}`)}
                    </option>
                  ))}
                </Select>
                <Input
                  className="min-w-40 flex-1 font-mono"
                  aria-label={t("permissionRules.pattern")}
                  value={rule.pattern}
                  placeholder={PLACEHOLDER[rule.tool]}
                  spellCheck={false}
                  disabled={!canManage}
                  onChange={(e) => set(i, { pattern: e.target.value })}
                />
                {canManage && (
                  <div className="flex">
                    <IconButton aria-label={t("permissionRules.up")} disabled={i === 0} onClick={() => move(i, -1)}>
                      <ArrowUp size={15} />
                    </IconButton>
                    <IconButton aria-label={t("permissionRules.down")} disabled={i === draft.length - 1} onClick={() => move(i, 1)}>
                      <ArrowDown size={15} />
                    </IconButton>
                    <IconButton aria-label={t("permissionRules.remove")} onClick={() => setDraft((d) => d.filter((_, j) => j !== i))}>
                      <Trash2 size={15} />
                    </IconButton>
                  </div>
                )}
              </div>
              {rule.pattern.trim() && errors[i] && <p className="text-xs text-bad">{t(`permissionRules.hint.${rule.tool}`)}</p>}
            </li>
          ))}
        </ol>
      )}
      {canManage && (
        <div className="flex flex-wrap items-center gap-2">
          <GhostButton
            disabled={draft.length >= MAX_PERMISSION_RULES}
            onClick={() => setDraft((d) => [...d, { action: "deny", tool: "bash", pattern: "" }])}
          >
            <Plus size={14} />
            {t("permissionRules.add")}
          </GhostButton>
          {changed && (
            <>
              <Button disabled={saving || errors.some(Boolean)} onClick={() => onSave(draft.map((r) => ({ ...r, pattern: r.pattern.trim() })))}>
                {t("settings.save")}
              </Button>
              <GhostButton onClick={() => setDraft(JSON.parse(saved) as Draft[])}>{t("permissionRules.discard")}</GhostButton>
            </>
          )}
        </div>
      )}
      {changed && errors.some(Boolean) && <Notice>{t("permissionRules.invalid")}</Notice>}
      <HowItWorks>
        <p>{t("permissionRules.how")}</p>
        <p>{t("permissionRules.clis")}</p>
      </HowItWorks>
      {status}
    </Section>
  );
}
