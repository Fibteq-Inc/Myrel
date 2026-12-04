import { useT } from "@myrel/i18n/react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { type Href, Stack, useRouter } from "expo-router";
import { Menu, Settings } from "lucide-react-native";
import { useState } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { HomeChat } from "../../components/home/chat";
import { HomeDrawer } from "../../components/home/drawer";
import { Button, errorMessage, Input, MyrelMark, Spinner } from "../../components/ui";
import { useSession } from "../../lib/session";
import { makeStyles, useColors } from "../../theme";

/**
 * The home screen, as on the web: the home coordinator's chat over all of the person's projects, which
 * the ☰ menu lists. Someone without projects yet starts their first one here.
 */
export default function HomeScreen() {
  const colors = useColors();
  const styles = useStyles();
  const t = useT();
  const { api, server } = useSession();
  // Polled so live work and waiting cards stay current; the menu and the chat read the same list.
  const projects = useQuery({ queryKey: ["projects", server], queryFn: () => api.listProjects(), refetchInterval: 15_000 });
  const [menu, setMenu] = useState(false);
  const router = useRouter();
  const list = projects.data ?? [];

  return (
    <>
      <Stack.Screen
        options={{
          title: t("nav.home"),
          headerLeft: () => (
            <Pressable accessibilityRole="button" accessibilityLabel={t("shell.openMenu")} hitSlop={10} onPress={() => setMenu(true)} style={{ marginRight: 12 }}>
              <Menu size={22} color={colors.fg} />
            </Pressable>
          ),
          headerRight: () => (
            <Pressable accessibilityRole="button" accessibilityLabel={t("settings.title")} hitSlop={10} onPress={() => router.push("/settings" as Href)}>
              <Settings size={20} color={colors.subtle} />
            </Pressable>
          ),
        }}
      />
      {projects.isPending ? (
        <View style={styles.center}>
          <Spinner size={22} color={colors.subtle} />
        </View>
      ) : projects.error ? (
        <View style={styles.center}>
          <Text style={styles.error}>{errorMessage(projects.error, t("common.error"))}</Text>
          <Button variant="ghost" onPress={() => void projects.refetch()}>
            {t("mobile.retry")}
          </Button>
        </View>
      ) : list.length > 0 ? (
        <HomeChat projects={list} />
      ) : (
        <FirstProject />
      )}
      <HomeDrawer open={menu} onClose={() => setMenu(false)} projects={list} />
    </>
  );
}

function FirstProject() {
  const styles = useStyles();
  const t = useT();
  const { api, server } = useSession();
  const router = useRouter();
  const queryClient = useQueryClient();
  const [name, setName] = useState("");
  const create = useMutation({
    mutationFn: (projectName: string) => api.createProject({ name: projectName }),
    onSuccess: (project) => {
      setName("");
      void queryClient.invalidateQueries({ queryKey: ["projects", server] });
      router.push(`/projects/${project.id}` as Href);
    },
  });
  return (
    <View style={styles.center}>
      <MyrelMark size={44} />
      <Text style={styles.title}>{t("projects.start")}</Text>
      <Text style={styles.hint}>{t("projects.intro")}</Text>
      <View style={styles.form}>
        <Input
          value={name}
          onChangeText={setName}
          placeholder={t("projects.name")}
          autoCapitalize="sentences"
          returnKeyType="done"
          onSubmitEditing={() => name.trim() && create.mutate(name.trim())}
        />
        {create.error && <Text style={styles.error}>{errorMessage(create.error, t("common.error"))}</Text>}
        <Button onPress={() => create.mutate(name.trim())} pending={create.isPending} disabled={!name.trim()}>
          {t("projects.create")}
        </Button>
      </View>
    </View>
  );
}

const useStyles = makeStyles((colors) =>
  StyleSheet.create({
    center: { flex: 1, alignItems: "center", justifyContent: "center", gap: 12, padding: 24 },
    title: { color: colors.fg, fontSize: 20, fontWeight: "600" },
    hint: { color: colors.subtle, fontSize: 14, lineHeight: 20, textAlign: "center" },
    form: { alignSelf: "stretch", gap: 10, marginTop: 8 },
    error: { color: colors.bad, fontSize: 14 },
  }),
);
