import type { ProjectGroup } from "@myrel/client";
import { hiddenCounts } from "@myrel/client";
import { useT } from "@myrel/i18n/react";
import type { Project, ProjectCategory } from "@myrel/protocol";
import { ArrowDown, ArrowUp, Check, ChevronRight, FolderPlus, MoreHorizontal, Pencil, Pin, PinOff, Trash2 } from "lucide-react";
import { type DragEvent, type FormEvent, type ReactNode, useState } from "react";
import { useCategoryActions } from "../../lib/project-categories";
import { cn, errorMessage } from "../../lib/ui";
import { usePinProject } from "../project-pin";
import { useConfirm } from "../ui/confirm";
import { Menu, MenuItem, MenuLabel, MenuSeparator } from "../ui/menu";

/** A project dragged over the sidebar's headings. */
const DRAG_TYPE = "application/x-myrel-project";

/** A project row's menu takes no room until its row (a `group`) is hovered or focused, or their menu is open. */
const onHover = "hidden flex-none group-hover:block group-focus-within:block has-[[aria-expanded=true]]:block [@media(hover:none)]:block";
const toolClass = "flex size-7 items-center justify-center rounded-md text-subtle hover:bg-hover hover:text-fg";

/** "2 at work" and "1 waiting for you", as a project's row and a folded heading show them. */
export function CountMarks({ working, waiting }: { working: number; waiting: number }) {
  const t = useT();
  return (
    <>
      {working > 0 && (
        <span
          role="img"
          className="size-1.5 flex-none animate-pulse rounded-full bg-accent"
          title={t("projects.working", { count: working })}
          aria-label={t("projects.working", { count: working })}
        />
      )}
      {waiting > 0 && (
        <span
          role="img"
          className="flex h-[18px] min-w-[18px] flex-none items-center justify-center rounded-full border border-warn-line bg-warn-soft px-1.5 text-[11px] font-medium text-warn"
          title={t("projects.waiting", { count: waiting })}
          aria-label={t("projects.waiting", { count: waiting })}
        >
          {waiting}
        </span>
      )}
    </>
  );
}

/** What makes a project's row one that can be dragged onto a heading. */
export function dragProject(project: Project) {
  return {
    draggable: true,
    onDragStart: (e: DragEvent) => {
      e.dataTransfer.setData(DRAG_TYPE, project.id);
      e.dataTransfer.effectAllowed = "move";
    },
  };
}

/**
 * One heading of the sidebar's project list with its projects. Folded, it shows how many of the projects
 * it hides are at work and how many threads wait, and keeps only the open project in sight. A project
 * dropped anywhere on it is filed here.
 */
export function CategorySection({
  group,
  siblings,
  folded,
  onFold,
  current,
  pinnedHere,
  onDropProject,
  children,
}: {
  group: ProjectGroup;
  /** Its scope's categories in order, for moving it among them. */
  siblings: ProjectCategory[];
  folded: boolean;
  onFold: (folded: boolean) => void;
  /** The project open on the page. */
  current: string | undefined;
  /** Some of its projects are pinned, so they show above the headings. */
  pinnedHere: boolean;
  onDropProject: (projectId: string) => void;
  children: (project: Project) => ReactNode;
}) {
  const t = useT();
  const { category, projects } = group;
  const [over, setOver] = useState(false);
  const [renaming, setRenaming] = useState(false);
  const name = category?.name ?? t("categories.other");
  const shown = folded ? projects.filter((p) => p.id === current) : projects;
  const hidden = hiddenCounts(folded ? projects.filter((p) => p.id !== current) : []);
  return (
    <li
      className={cn("mt-2 rounded-lg", over && "bg-accent-soft ring-1 ring-accent")}
      onDragOver={(e) => {
        if (!e.dataTransfer.types.includes(DRAG_TYPE)) return;
        e.preventDefault();
        e.dataTransfer.dropEffect = "move";
        setOver(true);
      }}
      onDragLeave={(e) => !e.currentTarget.contains(e.relatedTarget as Node) && setOver(false)}
      onDrop={(e) => {
        const id = e.dataTransfer.getData(DRAG_TYPE);
        setOver(false);
        if (!id) return;
        e.preventDefault();
        onDropProject(id);
      }}
    >
      {category && renaming ? (
        <RenameCategory category={category} onDone={() => setRenaming(false)} />
      ) : (
        <div className="group flex h-8 items-center gap-1 rounded-lg pl-2 pr-1">
          <button
            type="button"
            aria-expanded={!folded}
            onClick={() => onFold(!folded)}
            className="flex h-full min-w-0 flex-1 items-center gap-1 text-left text-[12.5px] font-medium text-muted hover:text-fg"
          >
            <span className="truncate" title={name}>
              {name}
            </span>
            <ChevronRight size={12} className={cn("flex-none text-subtle transition-transform", !folded && "rotate-90")} aria-hidden="true" />
            {folded && (
              <span className="flex-none font-normal tabular-nums text-subtle" aria-label={t("categories.count", { count: projects.length })}>
                {projects.length}
              </span>
            )}
          </button>
          <CountMarks {...hidden} />
          {/* Its room is kept, so the counts line up with the projects' under and above it. */}
          <span className="size-7 flex-none opacity-0 group-focus-within:opacity-100 group-hover:opacity-100 has-[[aria-expanded=true]]:opacity-100 [@media(hover:none)]:opacity-100">
            {category && <CategoryMenu category={category} siblings={siblings} empty={projects.length === 0 && !pinnedHere} onRename={() => setRenaming(true)} />}
          </span>
        </div>
      )}
      {shown.length > 0 && <ul aria-label={name}>{shown.map(children)}</ul>}
      {!folded && projects.length === 0 && <p className="px-2 pb-1.5 pt-0.5 text-[12.5px] text-subtle">{t(pinnedHere ? "categories.allPinned" : "categories.empty")}</p>}
    </li>
  );
}

function CategoryMenu({ category, siblings, empty, onRename }: { category: ProjectCategory; siblings: ProjectCategory[]; empty: boolean; onRename: () => void }) {
  const t = useT();
  const confirm = useConfirm();
  const { move, remove } = useCategoryActions();
  const at = siblings.findIndex((c) => c.id === category.id);
  return (
    <Menu label={t("categories.menu", { name: category.name })} className={toolClass} trigger={<MoreHorizontal size={15} aria-hidden="true" />}>
      {(close) => {
        const run = (fn: () => void) => () => {
          close();
          fn();
        };
        return (
          <>
            <MenuItem icon={<Pencil size={15} />} onSelect={run(onRename)}>
              {t("categories.rename")}
            </MenuItem>
            {at > 0 && (
              <MenuItem icon={<ArrowUp size={15} />} onSelect={run(() => move(category, siblings, -1))}>
                {t("categories.up")}
              </MenuItem>
            )}
            {at < siblings.length - 1 && (
              <MenuItem icon={<ArrowDown size={15} />} onSelect={run(() => move(category, siblings, 1))}>
                {t("categories.down")}
              </MenuItem>
            )}
            <MenuSeparator />
            <MenuItem
              icon={<Trash2 size={15} />}
              className="text-bad hover:text-bad"
              onSelect={run(async () => {
                const ok =
                  empty ||
                  (await confirm({ title: t("categories.deleteConfirm", { name: category.name }), body: t("categories.deleteBody"), action: t("categories.delete"), danger: true }));
                if (ok) remove.mutate(category.id);
              })}
            >
              {t("categories.delete")}
            </MenuItem>
          </>
        );
      }}
    </Menu>
  );
}

/** A project row's ⋯: its pin, and which category it is in. */
export function ProjectMenu({ project, categories, onNewCategory }: { project: Project; categories: ProjectCategory[]; onNewCategory: () => void }) {
  const t = useT();
  const pin = usePinProject();
  const { assign } = useCategoryActions();
  const filed = categories.find((c) => c.id === project.categoryId)?.id ?? null;
  return (
    <span className={onHover}>
      <Menu label={t("categories.projectMenu", { name: project.name })} className={toolClass} trigger={<MoreHorizontal size={15} aria-hidden="true" />}>
        {(close) => (
          <>
            <MenuItem
              icon={project.pinned ? <PinOff size={15} /> : <Pin size={15} />}
              onSelect={() => {
                close();
                pin.mutate({ id: project.id, pinned: !project.pinned });
              }}
            >
              {project.pinned ? t("projects.unpin") : t("projects.pin")}
            </MenuItem>
            <MenuSeparator />
            {categories.length > 0 && (
              <>
                <MenuLabel>{t("categories.label")}</MenuLabel>
                <div className="max-h-64 overflow-y-auto">
                  {[...categories, null].map((c) => (
                    <MenuItem
                      key={c?.id ?? "other"}
                      onSelect={() => {
                        close();
                        if ((c?.id ?? null) !== filed) assign.mutate({ projectId: project.id, categoryId: c?.id ?? null });
                      }}
                    >
                      <span className="min-w-0 flex-1 truncate">{c?.name ?? t("categories.other")}</span>
                      {(c?.id ?? null) === filed && <Check size={14} className="flex-none text-accent" aria-label={t("sidebar.current")} />}
                    </MenuItem>
                  ))}
                </div>
                <MenuSeparator />
              </>
            )}
            <MenuItem
              icon={<FolderPlus size={15} />}
              onSelect={() => {
                close();
                onNewCategory();
              }}
            >
              {t("categories.new")}
            </MenuItem>
          </>
        )}
      </Menu>
    </span>
  );
}

/** Names a new category; the project whose menu asked for it goes in it. */
export function NewCategory({ organizationId, project, onDone }: { organizationId: string | null; project: Project | null; onDone: () => void }) {
  const t = useT();
  const { create } = useCategoryActions();
  return (
    <div className="flex-none px-2 pb-1 pt-1">
      <NameForm
        initial=""
        pending={create.isPending}
        error={create.error}
        onCancel={onDone}
        onSubmit={(name) => create.mutate({ name, organizationId, projectId: project?.id ?? null }, { onSuccess: onDone })}
      />
      {project && <p className="px-1 pt-1 text-[11.5px] text-subtle">{t("categories.newFor", { name: project.name })}</p>}
    </div>
  );
}

function RenameCategory({ category, onDone }: { category: ProjectCategory; onDone: () => void }) {
  const { rename } = useCategoryActions();
  return (
    <NameForm
      initial={category.name}
      pending={rename.isPending}
      error={rename.error}
      onCancel={onDone}
      onSubmit={(name) => (name === category.name ? onDone() : rename.mutate({ id: category.id, name }, { onSuccess: onDone }))}
    />
  );
}

function NameForm({
  initial,
  pending,
  error,
  onSubmit,
  onCancel,
}: {
  initial: string;
  pending: boolean;
  error: Error | null;
  onSubmit: (name: string) => void;
  onCancel: () => void;
}) {
  const t = useT();
  const [name, setName] = useState(initial);
  function submit(e: FormEvent) {
    e.preventDefault();
    if (name.trim()) onSubmit(name.trim());
  }
  return (
    <form onSubmit={submit}>
      <input
        aria-label={t("categories.name")}
        value={name}
        onChange={(e) => setName(e.target.value)}
        onFocus={(e) => e.target.select()}
        onKeyDown={(e) => e.key === "Escape" && onCancel()}
        // Leaving an unchanged name behind closes the field; a typed one stays until Enter or Escape.
        onBlur={() => !pending && name.trim() === initial && onCancel()}
        placeholder={t("categories.name")}
        maxLength={60}
        disabled={pending}
        autoFocus
        className="h-8 w-full rounded-lg border border-edge bg-field px-2.5 text-[13px] text-fg outline-none placeholder:text-subtle focus:border-accent"
      />
      {error && <p className="px-1 pt-1 text-xs text-bad">{errorMessage(error, t)}</p>}
    </form>
  );
}
