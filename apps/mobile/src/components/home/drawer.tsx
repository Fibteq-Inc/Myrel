import { groupProjects, hiddenCounts, projectCounts } from "@myrel/client";
import { useT } from "@myrel/i18n/react";
import type { LiveThread, Project, ProjectCategory } from "@myrel/protocol";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import * as Haptics from "expo-haptics";
import { type Href, useRouter } from "expo-router";
import { ArrowDown, ArrowUp, ChevronRight, Ellipsis, FolderPlus, House, Pencil, Pin, PinOff, Plus, Settings, Trash2 } from "lucide-react-native";
import { useState } from "react";
import { Alert, Modal, Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useFolded, useProjectCategories, useProjectListActions } from "../../lib/project-categories";
import { useSession } from "../../lib/session";
import { makeStyles, radius, useColors } from "../../theme";
import { ProjectBadge } from "../project-badge";
import { errorMessage, Input, MyrelMark } from "../ui";
import { CategoryName, DrawerMenu, type DrawerMenuSection } from "./project-menu";

/** The menu open over the drawer, and what it is about. */
type OpenMenu = { kind: "add" } | { kind: "project"; project: Project } | { kind: "category"; category: ProjectCategory };

/**
 * The app's menu, opened from the home screen's ☰, as the web's sidebar: Home, the person's projects
 * with their open threads, and Settings. Pinned ones come first, set apart from the rest by a line; the
 * rest sit under the person's own categories, if they made any. A project's ⋯ (or a long press) pins it and
 * picks its category.
 */
export function HomeDrawer({ open, onClose, projects }: { open: boolean; onClose: () => void; projects: Project[] }) {
  const t = useT();
  const colors = useColors();
  const styles = useStyles();
  const insets = useSafeAreaInsets();
  const router = useRouter();
  const { api, server } = useSession();
  const queryClient = useQueryClient();
  const [unfolded, setUnfolded] = useState<Record<string, boolean>>({});
  const [creating, setCreating] = useState<"project" | { categoryFor: Project | null } | null>(null);
  const [menu, setMenu] = useState<OpenMenu | null>(null);
  const [renaming, setRenaming] = useState<string | null>(null);
  const categories = useProjectCategories();
  const [folded, fold] = useFolded();
  const actions = useProjectListActions();
  // Every scope's categories are here, so an organization's say whose they are.
  const inOrgs = !!categories?.some((c) => c.organizationId);
  const { data: orgs = [] } = useQuery({ queryKey: ["orgs", server], queryFn: () => api.listOrgs(), enabled: inOrgs });
  const [name, setName] = useState("");
  const [archiveOpen, setArchiveOpen] = useState(false);
  const { data: archived = [] } = useQuery({ queryKey: ["projects", server, "archived"], queryFn: () => api.listArchivedProjects(), enabled: open });
  const go = (href: string) => {
    onClose();
    router.push(href as Href);
  };
  const create = useMutation({
    mutationFn: (projectName: string) => api.createProject({ name: projectName }),
    onSuccess: (project) => {
      setCreating(null);
      setName("");
      void queryClient.invalidateQueries({ queryKey: ["projects", server] });
      go(`/projects/${project.id}`);
    },
  });
  const siblingsOf = (organizationId: string | null) => (categories ?? []).filter((c) => c.organizationId === organizationId);
  const nameOf = (c: ProjectCategory) => {
    const org = orgs.find((o) => o.id === c.organizationId);
    return org ? t("categories.inOrg", { name: c.name, org: org.name }) : c.name;
  };
  const { pinned, groups } = groupProjects(projects, categories ?? []);

  const newCategory = (project: Project | null) => ({
    label: t("categories.new"),
    Icon: FolderPlus,
    run: () => {
      actions.create.reset();
      setCreating({ categoryFor: project });
    },
  });
  const projectMenu = (p: Project): DrawerMenuSection[] => {
    const choices = siblingsOf(p.organizationId ?? null);
    const filed = choices.find((c) => c.id === p.categoryId)?.id ?? null;
    return [
      {
        items: [
          {
            label: p.pinned ? t("projects.unpin") : t("projects.pin"),
            Icon: p.pinned ? PinOff : Pin,
            run: () => actions.pin.mutate({ id: p.id, pinned: !p.pinned }),
          },
        ],
      },
      ...(choices.length > 0
        ? [
            {
              title: t("categories.label"),
              items: [...choices, null].map((c) => ({
                label: c?.name ?? t("categories.other"),
                checked: (c?.id ?? null) === filed,
                run: () => {
                  if ((c?.id ?? null) !== filed) actions.assign.mutate({ projectId: p.id, categoryId: c?.id ?? null });
                },
              })),
            },
          ]
        : []),
      { items: [newCategory(p)] },
    ];
  };
  const categoryMenu = (c: ProjectCategory): DrawerMenuSection[] => {
    const siblings = siblingsOf(c.organizationId);
    const at = siblings.findIndex((x) => x.id === c.id);
    const remove = () => {
      actions.remove.mutate(c.id);
      fold(c.id, false);
    };
    return [
      {
        items: [
          {
            label: t("categories.rename"),
            Icon: Pencil,
            run: () => {
              actions.rename.reset();
              setRenaming(c.id);
            },
          },
          ...(at > 0 ? [{ label: t("categories.up"), Icon: ArrowUp, run: () => actions.move(c, siblings, -1) }] : []),
          ...(at < siblings.length - 1 ? [{ label: t("categories.down"), Icon: ArrowDown, run: () => actions.move(c, siblings, 1) }] : []),
        ],
      },
      {
        items: [
          {
            label: t("categories.delete"),
            Icon: Trash2,
            danger: true,
            run: () => {
              if (!projects.some((p) => p.categoryId === c.id)) return remove();
              Alert.alert(t("categories.deleteConfirm", { name: c.name }), t("categories.deleteBody"), [
                { text: t("common.cancel"), style: "cancel" },
                { text: t("categories.delete"), style: "destructive", onPress: remove },
              ]);
            },
          },
        ],
      },
    ];
  };

  const row = (p: Project) => (
    <ProjectRow
      key={p.id}
      project={p}
      open={unfolded[p.id] ?? false}
      onToggle={(next) => setUnfolded((u) => ({ ...u, [p.id]: next }))}
      onGo={go}
      onPin={() => actions.pin.mutate({ id: p.id, pinned: !p.pinned })}
      // A server without categories has only the pin to offer, so the row keeps its pin button there.
      onMenu={categories ? () => setMenu({ kind: "project", project: p }) : undefined}
    />
  );

  return (
    <Modal visible={open} transparent animationType="fade" onRequestClose={() => (menu ? setMenu(null) : onClose())} statusBarTranslucent>
      <View style={styles.frame}>
        <View style={[styles.panel, { paddingTop: insets.top + 8, paddingBottom: Math.max(insets.bottom, 8) }]}>
          <View style={styles.brand}>
            <MyrelMark size={28} />
            <Text style={styles.brandText}>Myrel</Text>
          </View>
          <Pressable accessibilityRole="button" accessibilityState={{ selected: true }} onPress={onClose} style={[styles.item, styles.itemActive]}>
            <House size={18} color={colors.accent} />
            <Text style={[styles.itemText, { color: colors.fg }]}>{t("nav.home")}</Text>
          </Pressable>

          <View style={styles.section}>
            <Text style={styles.sectionTitle}>{t("rail.projects")}</Text>
            <Pressable accessibilityRole="button" accessibilityLabel={t(categories ? "categories.add" : "mobile.newProject")} hitSlop={10} onPress={() => (categories ? setMenu({ kind: "add" }) : setCreating((v) => (v ? null : "project")))}>
              <Plus size={18} color={colors.subtle} />
            </Pressable>
          </View>
          {creating === "project" && (
            <View style={{ paddingHorizontal: 8, gap: 6, marginBottom: 6 }}>
              <Input
                value={name}
                onChangeText={setName}
                placeholder={t("projects.name")}
                autoFocus
                autoCapitalize="sentences"
                returnKeyType="done"
                editable={!create.isPending}
                onSubmitEditing={() => name.trim() && create.mutate(name.trim())}
              />
              {create.error && <Text style={styles.error}>{errorMessage(create.error, t("common.error"))}</Text>}
            </View>
          )}
          {creating && creating !== "project" && (
            <CategoryName
              key={creating.categoryFor?.id ?? "new"}
              note={creating.categoryFor ? t("categories.newFor", { name: creating.categoryFor.name }) : undefined}
              pending={actions.create.isPending}
              error={actions.create.error}
              onCancel={() => setCreating(null)}
              onSubmit={(name) => actions.create.mutate({ name, project: creating.categoryFor }, { onSuccess: () => setCreating(null) })}
            />
          )}
          <ScrollView style={{ flex: 1 }} contentContainerStyle={{ paddingHorizontal: 8, paddingBottom: 8 }} keyboardShouldPersistTaps="handled">
            {pinned.map(row)}
            {pinned.length > 0 && groups.length > 0 && <View style={styles.pinLine} />}
            {!categories?.length
              ? groups.flatMap((g) => g.projects).map(row)
              : groups.map(({ category, projects: inside }) => {
                  const key = category?.id ?? "other";
                  const isFolded = folded.has(key);
                  const hidden = hiddenCounts(isFolded ? inside : []);
                  const label = category ? nameOf(category) : t("categories.other");
                  return (
                    <View key={key} style={styles.category}>
                      {category && renaming === category.id ? (
                        <CategoryName
                          initial={category.name}
                          pending={actions.rename.isPending}
                          error={actions.rename.error}
                          onCancel={() => setRenaming(null)}
                          onSubmit={(name) => actions.rename.mutate({ id: category.id, name }, { onSuccess: () => setRenaming(null) })}
                        />
                      ) : (
                        <View style={styles.projectRow}>
                          <Pressable
                            accessibilityRole="button"
                            accessibilityState={{ expanded: !isFolded }}
                            accessibilityLabel={[
                              label,
                              ...(isFolded ? [t("categories.count", { count: inside.length })] : []),
                              ...(hidden.working > 0 ? [t("projects.working", { count: hidden.working })] : []),
                              ...(hidden.waiting > 0 ? [t("projects.waiting", { count: hidden.waiting })] : []),
                            ].join(", ")}
                            onPress={() => fold(key, !isFolded)}
                            onLongPress={category ? () => setMenu({ kind: "category", category }) : undefined}
                            style={styles.heading}
                          >
                            <Text style={styles.headingText} numberOfLines={1}>
                              {label}
                            </Text>
                            <ChevronRight size={13} color={colors.subtle} style={isFolded ? undefined : { transform: [{ rotate: "90deg" }] }} />
                            {isFolded && <Text style={styles.count}>{inside.length}</Text>}
                            <View style={{ flex: 1 }} />
                            <Counts {...hidden} />
                          </Pressable>
                          {category ? (
                            <Pressable
                              accessibilityRole="button"
                              accessibilityLabel={t("categories.menu", { name: category.name })}
                              hitSlop={6}
                              onPress={() => setMenu({ kind: "category", category })}
                              style={styles.pin}
                            >
                              <Ellipsis size={16} color={colors.subtle} />
                            </Pressable>
                          ) : (
                            <View style={styles.pin} />
                          )}
                        </View>
                      )}
                      {!isFolded && inside.map(row)}
                      {!isFolded && inside.length === 0 && (
                        <Text style={styles.empty}>{t(pinned.some((p) => p.categoryId === category?.id) ? "categories.allPinned" : "categories.empty")}</Text>
                      )}
                    </View>
                  );
                })}
            {archived.length > 0 && (
              <View style={styles.category}>
                <Pressable accessibilityRole="button" accessibilityState={{ expanded: archiveOpen }} onPress={() => setArchiveOpen(!archiveOpen)} style={styles.heading}>
                  <Text style={styles.headingText}>{t("archiveProject.list")}</Text>
                  <ChevronRight size={13} color={colors.subtle} style={archiveOpen ? { transform: [{ rotate: "90deg" }] } : undefined} />
                  <Text style={styles.count}>{archived.length}</Text>
                </Pressable>
                {archiveOpen &&
                  archived.map((p) => (
                    <Pressable
                      key={p.id}
                      accessibilityRole="button"
                      onPress={() => go(`/projects/${p.id}`)}
                      style={({ pressed }) => [styles.project, { paddingLeft: 8 }, pressed && { backgroundColor: colors.hover }]}
                    >
                      <ProjectBadge name={p.name} icon={p.icon} color={p.color} size={24} />
                      <Text style={[styles.projectName, { color: colors.subtle }]} numberOfLines={1}>
                        {p.name}
                      </Text>
                    </Pressable>
                  ))}
              </View>
            )}
          </ScrollView>

          <View style={styles.footer}>
            <Pressable accessibilityRole="button" onPress={() => go("/settings")} style={({ pressed }) => [styles.item, pressed && { backgroundColor: colors.hover }]}>
              <Settings size={18} color={colors.muted} />
              <Text style={styles.itemText}>{t("settings.title")}</Text>
            </Pressable>
          </View>
        </View>
        <Pressable accessibilityRole="button" accessibilityLabel={t("shell.closeMenu")} onPress={onClose} style={styles.scrim} />
        {menu && (
          <DrawerMenu
            title={menu.kind === "add" ? t("rail.projects") : menu.kind === "project" ? menu.project.name : nameOf(menu.category)}
            sections={
              menu.kind === "project"
                ? projectMenu(menu.project)
                : menu.kind === "category"
                  ? categoryMenu(menu.category)
                  : [{ items: [{ label: t("mobile.newProject"), Icon: Plus, run: () => setCreating("project") }, newCategory(null)] }]
            }
            onClose={() => setMenu(null)}
          />
        )}
      </View>
    </Modal>
  );
}

/** The dot for threads at work and the number that wait, beside a project or on a folded heading. */
function Counts({ working, waiting }: { working: number; waiting: number }) {
  const t = useT();
  const colors = useColors();
  const styles = useStyles();
  return (
    <>
      {working > 0 && <View style={[styles.dot, { backgroundColor: colors.accent }]} accessibilityLabel={t("projects.working", { count: working })} />}
      {waiting > 0 && (
        <View style={styles.pill} accessibilityLabel={t("projects.waiting", { count: waiting })}>
          <Text style={styles.pillText}>{waiting}</Text>
        </View>
      )}
    </>
  );
}

function ProjectRow({
  project: p,
  open,
  onToggle,
  onGo,
  onPin,
  onMenu,
}: {
  project: Project;
  open: boolean;
  onToggle: (open: boolean) => void;
  onGo: (href: string) => void;
  onPin: () => void;
  /** Opens the project's menu; missing when there is only the pin to offer. */
  onMenu?: () => void;
}) {
  const t = useT();
  const colors = useColors();
  const styles = useStyles();
  const live = p.live ?? [];
  return (
    <View>
      <View style={styles.projectRow}>
        <Pressable
          accessibilityRole="button"
          accessibilityState={{ expanded: open }}
          accessibilityLabel={t(open ? "nav.hideThreads" : "nav.showThreads", { name: p.name })}
          hitSlop={6}
          onPress={() => onToggle(!open)}
          style={styles.chevron}
        >
          <ChevronRight size={15} color={colors.subtle} style={open ? { transform: [{ rotate: "90deg" }] } : undefined} />
        </Pressable>
        <Pressable
          accessibilityRole="button"
          accessibilityHint={onMenu ? undefined : p.pinned ? t("projects.unpin") : t("projects.pin")}
          onPress={() => onGo(`/projects/${p.id}`)}
          onLongPress={() => {
            void Haptics.selectionAsync().catch(() => {});
            (onMenu ?? onPin)();
          }}
          style={({ pressed }) => [styles.project, pressed && { backgroundColor: colors.hover }]}
        >
          <ProjectBadge name={p.name} icon={p.icon} color={p.color} size={24} />
          <Text style={styles.projectName} numberOfLines={1}>
            {p.name}
          </Text>
          <Counts {...projectCounts(p)} />
          {onMenu && p.pinned && (
            <View accessible accessibilityLabel={t("projects.pinned")}>
              <Pin size={13} color={colors.link} fill={colors.link} />
            </View>
          )}
        </Pressable>
        {onMenu ? (
          <Pressable accessibilityRole="button" accessibilityLabel={t("categories.projectMenu", { name: p.name })} hitSlop={6} onPress={onMenu} style={styles.pin}>
            <Ellipsis size={16} color={colors.subtle} />
          </Pressable>
        ) : (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={p.pinned ? t("projects.unpin") : t("projects.pin")}
            accessibilityState={{ selected: !!p.pinned }}
            hitSlop={6}
            onPress={onPin}
            style={styles.pin}
          >
            <Pin size={15} color={p.pinned ? colors.link : colors.subtle} fill={p.pinned ? colors.link : "transparent"} />
          </Pressable>
        )}
      </View>
      {open && (
        <View style={styles.threads}>
          {live.map((thread) => (
            <ThreadRow key={thread.id} thread={thread} onPress={() => onGo(`/projects/${p.id}/threads/${thread.id}`)} />
          ))}
          {live.length === 0 && <Text style={[styles.threadText, { paddingHorizontal: 8, paddingVertical: 6 }]}>{t("nav.noLive")}</Text>}
          <Pressable accessibilityRole="button" onPress={() => onGo(`/projects/${p.id}`)} style={styles.thread}>
            <Text style={styles.threadText}>{t("nav.allThreads")}</Text>
          </Pressable>
        </View>
      )}
    </View>
  );
}

function ThreadRow({ thread, onPress }: { thread: LiveThread; onPress: () => void }) {
  const colors = useColors();
  const styles = useStyles();
  const dot = { working: colors.accent, queued: colors.subtle, waiting: colors.warn, failed: colors.bad, replied: colors.ok }[thread.state];
  return (
    <Pressable accessibilityRole="button" onPress={onPress} style={({ pressed }) => [styles.thread, pressed && { backgroundColor: colors.hover }]}>
      <View style={[styles.dot, { backgroundColor: dot }]} />
      <Text style={[styles.threadText, { flex: 1 }]} numberOfLines={1}>
        {thread.title}
      </Text>
    </Pressable>
  );
}

const useStyles = makeStyles((colors) =>
  StyleSheet.create({
    frame: { flex: 1, flexDirection: "row" },
    panel: { width: "82%", maxWidth: 340, backgroundColor: colors.panel, borderRightWidth: 1, borderColor: colors.line },
    scrim: { flex: 1, backgroundColor: colors.scrim },
    brand: { flexDirection: "row", alignItems: "center", gap: 10, paddingHorizontal: 16, paddingVertical: 10 },
    brandText: { color: colors.fg, fontSize: 17, fontWeight: "600" },
    item: { flexDirection: "row", alignItems: "center", gap: 12, marginHorizontal: 8, paddingHorizontal: 10, paddingVertical: 10, borderRadius: radius.md },
    itemActive: { backgroundColor: colors.card },
    itemText: { color: colors.muted, fontSize: 15 },
    section: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", paddingHorizontal: 18, paddingTop: 18, paddingBottom: 8 },
    sectionTitle: { color: colors.subtle, fontSize: 12, fontWeight: "600", letterSpacing: 0.7, textTransform: "uppercase" },
    projectRow: { flexDirection: "row", alignItems: "center" },
    pin: { width: 34, height: 40, alignItems: "center", justifyContent: "center" },
    pinLine: { height: StyleSheet.hairlineWidth, backgroundColor: colors.line, marginHorizontal: 8, marginVertical: 6 },
    category: { marginTop: 8 },
    heading: { flex: 1, minHeight: 38, flexDirection: "row", alignItems: "center", gap: 5, paddingLeft: 8, paddingRight: 4 },
    headingText: { flexShrink: 1, color: colors.muted, fontSize: 13.5, fontWeight: "600" },
    count: { color: colors.subtle, fontSize: 13.5 },
    empty: { color: colors.subtle, fontSize: 13, paddingHorizontal: 8, paddingBottom: 6 },
    chevron: { width: 26, height: 40, alignItems: "center", justifyContent: "center" },
    project: { flex: 1, flexDirection: "row", alignItems: "center", gap: 10, paddingVertical: 8, paddingRight: 4, borderRadius: radius.md },
    projectName: { flex: 1, color: colors.body, fontSize: 15 },
    dot: { width: 6, height: 6, borderRadius: 3 },
    pill: { minWidth: 20, height: 20, borderRadius: 10, paddingHorizontal: 6, alignItems: "center", justifyContent: "center", backgroundColor: colors.warnSoft, borderWidth: 1, borderColor: colors.warnLine },
    pillText: { color: colors.warn, fontSize: 11.5, fontWeight: "600" },
    threads: { marginLeft: 22, paddingLeft: 10, borderLeftWidth: 1, borderColor: colors.line, marginBottom: 6 },
    thread: { flexDirection: "row", alignItems: "center", gap: 8, paddingHorizontal: 8, paddingVertical: 8, borderRadius: 8 },
    threadText: { color: colors.muted, fontSize: 14 },
    footer: { borderTopWidth: 1, borderColor: colors.line, paddingTop: 8 },
    error: { color: colors.bad, fontSize: 13 },
  }),
);
