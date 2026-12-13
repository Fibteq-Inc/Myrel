import { codeLanguage, formatFileSize } from "@myrel/client";
import { useI18n } from "@myrel/i18n/react";
import { useQuery } from "@tanstack/react-query";
import { Stack, useLocalSearchParams, useRouter } from "expo-router";
import { MoreHorizontal, Share2 } from "lucide-react-native";
import { useCallback, useState } from "react";
import {
  Alert,
  Image,
  type LayoutChangeEvent,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from "react-native";
import { CodeView } from "../../../../components/code-view";
import { CsvView, HtmlView, MediaView, PdfView, ZipView } from "../../../../components/file-views";
import { MessageMarkdown } from "../../../../components/markdown";
import { Empty } from "../../../../components/project/empty";
import { useFileActions } from "../../../../components/project/file-actions";
import { Button, errorMessage, Spinner } from "../../../../components/ui";
import { dataUrlBase64, displayName, type FileKind, fileKind } from "../../../../lib/files";
import { useOpenLink } from "../../../../lib/links";
import { openWithSystem } from "../../../../lib/open-file";
import { useProject } from "../../../../lib/project";
import { useSession } from "../../../../lib/session";
import { makeStyles, mono, useColors } from "../../../../theme";

/** Largest text file shown in full; longer ones are cut. */
const MAX_TEXT = 200_000;

/** The file as a data URL (what the phone's viewer gets), and its text when it is text. */
type Preview = { kind: FileKind; type: string; size: number; dataUrl: string; text?: string };

/** Kinds read as text to be shown. */
const TEXT_KINDS = new Set<FileKind>(["text", "markdown", "csv", "html"]);

function readBlob(blob: Blob, as: "text" | "dataURL") {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result ?? ""));
    reader.onerror = () => reject(reader.error ?? new Error("read failed"));
    if (as === "text") reader.readAsText(blob);
    else reader.readAsDataURL(blob);
  });
}

/**
 * A preview of one project file, or with `local`, one in the project's folder on this person's
 * computer (an agent's message pointed to it; `thread` is where its worktree is): text (code
 * with syntax colors and line numbers), Markdown drawn like agent messages (links and file paths
 * open as they do there), and images that pinch to zoom on iOS. The header button hands any file
 * to the phone (Quick Look on iOS, a viewer app on Android) to zoom, share or save it; files with
 * no preview offer that in place.
 */
export default function FileScreen() {
  const { t } = useI18n();
  const colors = useColors();
  const styles = useStyles();
  const { path, local, thread } = useLocalSearchParams<{ path: string; local?: string; thread?: string }>();
  const { api, server } = useSession();
  const { projectId } = useProject();
  const preview = useQuery({
    queryKey: local ? ["local-file", server, projectId, thread ?? null, path] : ["file", server, projectId, path],
    queryFn: async (): Promise<Preview> => {
      const blob = local ? await api.getLocalFile(projectId, path, thread) : await api.getFile(projectId, path);
      const kind = fileKind(path, blob.type);
      const dataUrl = await readBlob(blob, "dataURL");
      const text = TEXT_KINDS.has(kind) ? (await readBlob(blob, "text")).slice(0, MAX_TEXT) : undefined;
      return { kind, type: blob.type, size: blob.size, dataUrl, text };
    },
    retry: local ? false : undefined,
  });
  const openLink = useOpenLink(projectId, thread);
  const name = displayName(path);
  const language = codeLanguage(path);
  const [opening, setOpening] = useState(false);
  // The PDF could not be drawn in the app (an older server without pdf.js, say): offer the phone's viewer.
  const [pdfFailed, setPdfFailed] = useState(false);
  const onPdfFailed = useCallback(() => setPdfFailed(true), []);
  const router = useRouter();
  const actions = useFileActions(projectId, {
    onMoved: (from, to) => {
      if (path === from || path.startsWith(`${from}/`)) router.setParams({ path: to + path.slice(from.length) });
    },
    onDeleted: (gone) => {
      if (path === gone || path.startsWith(`${gone}/`)) router.back();
    },
  });

  const open = async () => {
    if (!preview.data || opening) return;
    setOpening(true);
    try {
      await openWithSystem(preview.data.dataUrl, path, preview.data.type);
    } catch (err) {
      Alert.alert(t("mobile.openFileFailed"), errorMessage(err, ""));
    } finally {
      setOpening(false);
    }
  };

  return (
    <View style={{ flex: 1 }}>
      <Stack.Screen
        options={{
          title: name,
          headerRight: () =>
            preview.data ? (
              <View style={{ flexDirection: "row", alignItems: "center", gap: 18 }}>
                <Pressable accessibilityLabel={t("mobile.openFile")} hitSlop={10} disabled={opening} onPress={() => void open()}>
                  <Share2 size={20} color={opening ? colors.subtle : colors.fg} />
                </Pressable>
                {!local && (
                  <Pressable accessibilityLabel={t("files.more")} hitSlop={10} onPress={() => actions.open({ path, isFolder: false })}>
                    <MoreHorizontal size={20} color={colors.fg} />
                  </Pressable>
                )}
              </View>
            ) : null,
        }}
      />
      {preview.isPending ? (
        <View style={styles.center}>
          <Spinner size={22} color={colors.subtle} />
        </View>
      ) : preview.error ? (
        <Empty title={t("files.loadFailed")} body={errorMessage(preview.error, t("common.error"))} />
      ) : preview.data.kind === "markdown" ? (
        <ScrollView contentContainerStyle={{ padding: 16 }}>
          <MessageMarkdown body={preview.data.text ?? ""} onLink={openLink} />
        </ScrollView>
      ) : preview.data.kind === "text" && language ? (
        <CodeView text={preview.data.text ?? ""} language={language} />
      ) : preview.data.kind === "text" ? (
        <ScrollView contentContainerStyle={{ padding: 16 }}>
          <Text selectable style={styles.code}>
            {preview.data.text}
          </Text>
        </ScrollView>
      ) : preview.data.kind === "image" ? (
        <ZoomableImage uri={preview.data.dataUrl} label={name} onOpen={() => void open()} />
      ) : preview.data.kind === "pdf" && !pdfFailed ? (
        <PdfView base64={dataUrlBase64(preview.data.dataUrl)} path={path} server={server} onFailed={onPdfFailed} />
      ) : preview.data.kind === "video" || preview.data.kind === "audio" ? (
        <MediaView
          base64={dataUrlBase64(preview.data.dataUrl)}
          path={path}
          audio={preview.data.kind === "audio"}
          meta={formatFileSize(preview.data.size)}
        />
      ) : preview.data.kind === "csv" ? (
        <CsvView text={preview.data.text ?? ""} />
      ) : preview.data.kind === "html" ? (
        <HtmlView text={preview.data.text ?? ""} />
      ) : preview.data.kind === "archive" ? (
        <ZipView base64={dataUrlBase64(preview.data.dataUrl)} />
      ) : (
        <View style={{ flex: 1 }}>
          <Empty
            title={name}
            body={preview.data.kind === "pdf" ? t("files.pdfFailed") : preview.data.kind === "office" ? t("files.officeHint") : t("mobile.noPreviewOpen")}
          />
          <View style={{ paddingHorizontal: 24 }}>
            <Button onPress={() => void open()} pending={opening}>
              {t("mobile.openFile")}
            </Button>
          </View>
        </View>
      )}
      {actions.element}
    </View>
  );
}

/**
 * The image fit to the screen. iOS zooms it with a pinch in place; Android's ScrollView cannot
 * zoom, so a tap there opens it in the phone's viewer instead.
 */
function ZoomableImage({ uri, label, onOpen }: { uri: string; label: string; onOpen: () => void }) {
  const [size, setSize] = useState({ width: 0, height: 0 });
  const image = size.height > 0 && (
    <Image source={{ uri }} style={size} resizeMode="contain" accessibilityLabel={label} />
  );
  const measure = (e: LayoutChangeEvent) => setSize({ width: e.nativeEvent.layout.width, height: e.nativeEvent.layout.height });
  if (Platform.OS !== "ios")
    return (
      <Pressable style={{ flex: 1 }} onLayout={measure} onPress={onOpen}>
        {image}
      </Pressable>
    );
  return (
    <ScrollView
      style={{ flex: 1 }}
      onLayout={measure}
      maximumZoomScale={5}
      minimumZoomScale={1}
      centerContent
      bouncesZoom
      showsHorizontalScrollIndicator={false}
      showsVerticalScrollIndicator={false}
    >
      {image}
    </ScrollView>
  );
}

const useStyles = makeStyles((colors) =>
  StyleSheet.create({
    center: { flex: 1, alignItems: "center", justifyContent: "center" },
    code: { color: colors.body, fontFamily: mono, fontSize: 13, lineHeight: 19 },
  }),
);
