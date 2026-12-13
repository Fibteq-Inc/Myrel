import { type CsvTable, formatFileSize, listZip, parseCsv } from "@myrel/client";
import { useT } from "@myrel/i18n/react";
import { Directory, File, Paths } from "expo-file-system";
import { useVideoPlayer, VideoView } from "expo-video";
import { FileArchive, FileMusic } from "lucide-react-native";
import { useEffect, useMemo, useState } from "react";
import { FlatList, Platform, ScrollView, StyleSheet, Text, View } from "react-native";
import { WebView } from "react-native-webview";
import { base64Bytes, displayName } from "../lib/files";
import { makeStyles, mono, radius, useColors } from "../theme";
import { Spinner } from "./ui";

/**
 * The file written to the app's cache under its own name (players and the PDF view read files by
 * their extension), replacing what the last viewed file left there.
 */
export function useCachedFile(base64: string | undefined, path: string) {
  const [uri, setUri] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (!base64) return;
    let live = true;
    void (async () => {
      try {
        const dir = new Directory(Paths.cache, "view");
        if (dir.exists) dir.delete();
        dir.create({ intermediates: true });
        const file = new File(dir, displayName(path));
        await file.write(base64, { encoding: "base64" });
        if (live) setUri(file.uri);
      } catch {
        if (live) setFailed(true);
      }
    })();
    return () => {
      live = false;
    };
  }, [base64, path]);
  return { uri, failed };
}

function Loading() {
  const colors = useColors();
  return (
    <View style={{ flex: 1, alignItems: "center", justifyContent: "center" }}>
      <Spinner size={22} color={colors.subtle} />
    </View>
  );
}

/**
 * A PDF in the app. iOS's web view draws PDFs itself (pinch to zoom, text selection). Android's
 * cannot, so there pdf.js draws the pages; it comes from the Myrel server the app is signed in to
 * (`/pdfjs/`). When it cannot be drawn, `onFailed` lets the screen offer the phone's own viewer.
 */
export function PdfView({ base64, path, server, onFailed }: { base64: string; path: string; server: string; onFailed: () => void }) {
  const colors = useColors();
  const cached = useCachedFile(Platform.OS === "ios" ? base64 : undefined, path);
  useEffect(() => {
    if (cached.failed) onFailed();
  }, [cached.failed, onFailed]);
  if (Platform.OS === "ios") {
    if (!cached.uri) return <Loading />;
    const folder = cached.uri.slice(0, cached.uri.lastIndexOf("/") + 1);
    return (
      <WebView
        source={{ uri: cached.uri }}
        allowingReadAccessToURL={folder}
        originWhitelist={["file://*"]}
        style={{ flex: 1, backgroundColor: colors.sunken }}
        onError={onFailed}
      />
    );
  }
  return (
    <WebView
      source={{ html: pdfPage(server, colors.sunken), baseUrl: server }}
      // The bytes go in before the page's script runs; a message back says it failed.
      injectedJavaScriptBeforeContentLoaded={`window.PDF_BASE64=${JSON.stringify(base64)};true;`}
      onMessage={(e) => e.nativeEvent.data === "failed" && onFailed()}
      originWhitelist={[server]}
      setBuiltInZoomControls
      setDisplayZoomControls={false}
      style={{ flex: 1, backgroundColor: colors.sunken }}
      onError={onFailed}
    />
  );
}

function pdfPage(server: string, background: string) {
  return `<!doctype html><html><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, maximum-scale=5">
<style>html,body{margin:0;background:${background}}canvas{display:block;margin:8px auto;max-width:calc(100% - 16px)}</style>
</head><body><script type="module">
const fail = () => window.ReactNativeWebView.postMessage("failed");
try {
  const pdfjs = await import(${JSON.stringify(`${server}/pdfjs/pdf.min.mjs`)});
  pdfjs.GlobalWorkerOptions.workerSrc = ${JSON.stringify(`${server}/pdfjs/pdf.worker.min.mjs`)};
  const bin = atob(window.PDF_BASE64);
  const data = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) data[i] = bin.charCodeAt(i);
  const doc = await pdfjs.getDocument({ data }).promise;
  const width = document.body.clientWidth - 16;
  const ratio = Math.min(window.devicePixelRatio || 1, 3);
  const pages = [];
  for (let n = 1; n <= doc.numPages; n++) {
    const page = await doc.getPage(n);
    const vp = page.getViewport({ scale: 1 });
    const canvas = document.createElement("canvas");
    canvas.style.width = width + "px";
    canvas.style.height = (width * vp.height / vp.width) + "px";
    document.body.appendChild(canvas);
    pages.push({ page, canvas, drawn: false });
  }
  // Pages are drawn as they come near the screen, so long documents open fast.
  const observer = new IntersectionObserver((entries) => {
    for (const entry of entries) {
      const item = pages.find((p) => p.canvas === entry.target);
      if (!entry.isIntersecting || !item || item.drawn) continue;
      item.drawn = true;
      const vp = item.page.getViewport({ scale: (width / item.page.getViewport({ scale: 1 }).width) * ratio });
      item.canvas.width = vp.width;
      item.canvas.height = vp.height;
      item.page.render({ canvas: item.canvas, viewport: vp });
    }
  }, { rootMargin: "800px 0px" });
  for (const p of pages) observer.observe(p.canvas);
} catch (e) { fail(); }
</script></body></html>`;
}

/** Video, or audio (the same player, with a card above its controls). */
export function MediaView({ base64, path, audio, meta }: { base64: string; path: string; audio: boolean; meta: string }) {
  const styles = useStyles();
  const colors = useColors();
  const t = useT();
  const cached = useCachedFile(base64, path);
  if (cached.failed) return <Text style={[styles.note, { padding: 16 }]}>{audio ? t("files.audioFailed") : t("files.videoFailed")}</Text>;
  if (!cached.uri) return <Loading />;
  const player = <Player uri={cached.uri} audio={audio} background={colors.console} />;
  if (!audio) return player;
  return (
    <View style={{ flex: 1, padding: 16, gap: 16, justifyContent: "center" }}>
      <View style={styles.card}>
        <FileMusic size={28} color={colors.accent} />
        <View style={{ flex: 1, minWidth: 0 }}>
          <Text style={styles.cardTitle} numberOfLines={2}>
            {displayName(path)}
          </Text>
          <Text style={styles.cardMeta}>{meta}</Text>
        </View>
      </View>
      {player}
    </View>
  );
}

function Player({ uri, audio, background }: { uri: string; audio: boolean; background: string }) {
  const player = useVideoPlayer(uri, (p) => {
    p.loop = false;
  });
  return (
    <VideoView
      player={player}
      nativeControls
      contentFit="contain"
      allowsPictureInPicture={!audio}
      fullscreenOptions={{ enable: !audio }}
      style={audio ? { height: 72, borderRadius: radius.md, overflow: "hidden" } : { flex: 1, backgroundColor: background }}
    />
  );
}

const CELL = 132;

/** A CSV or TSV as a table: a fixed header row, sideways scroll for wide ones. */
export function CsvView({ text }: { text: string }) {
  const t = useT();
  const styles = useStyles();
  const table: CsvTable = useMemo(() => parseCsv(text), [text]);
  if (!table.rows.length) return <Text style={[styles.note, { padding: 16 }]}>{t("files.csvEmpty")}</Text>;
  const [head, ...body] = table.rows;
  const width = 44 + table.columns * CELL;
  const shown = body.length;
  const note =
    table.total - 1 > shown
      ? t("files.csvTruncated", { shown: String(shown), total: String(table.total - 1), columns: String(table.columns) })
      : t("files.csvSize", { rows: String(shown), columns: String(table.columns) });
  const row = (cells: string[], i: number | null) => (
    <View style={[styles.row, i === null && styles.headRow]}>
      <Text style={[styles.num, styles.cell]}>{i === null ? "" : i + 1}</Text>
      {Array.from({ length: table.columns }, (_, c) => (
        <Text key={c} numberOfLines={2} style={[styles.cell, { width: CELL }, i === null && styles.headCell]}>
          {cells[c] ?? ""}
        </Text>
      ))}
    </View>
  );
  return (
    <View style={{ flex: 1 }}>
      <ScrollView horizontal bounces={false} contentContainerStyle={{ minWidth: "100%" }}>
        <View style={{ width, flex: 1 }}>
          {row(head ?? [], null)}
          <FlatList data={body} keyExtractor={(_, i) => String(i)} renderItem={({ item, index }) => row(item, index)} initialNumToRender={40} />
        </View>
      </ScrollView>
      <Text style={[styles.note, styles.footer]}>{note}</Text>
    </View>
  );
}

/**
 * An HTML file, running: its own web view with scripts on, no bridge to the app, and links that
 * try to leave it stay put.
 */
export function HtmlView({ text }: { text: string }) {
  return (
    <WebView
      source={{ html: text }}
      originWhitelist={["about:*"]}
      onShouldStartLoadWithRequest={(req) => req.url === "about:blank" || req.url.startsWith("about:")}
      style={{ flex: 1 }}
    />
  );
}

/** What a zip holds, read from its directory at the end; none of it is unpacked. */
export function ZipView({ base64 }: { base64: string }) {
  const t = useT();
  const styles = useStyles();
  const colors = useColors();
  const listing = useMemo(() => listZip(base64Bytes(base64)), [base64]);
  if (!listing) return <Text style={[styles.note, { padding: 16 }]}>{t("files.noPreviewShort")}</Text>;
  return (
    <FlatList
      data={listing.entries}
      keyExtractor={(e) => e.path}
      contentContainerStyle={{ padding: 16 }}
      ListHeaderComponent={
        <View style={[styles.card, { marginBottom: 12 }]}>
          <FileArchive size={22} color={colors.accent} />
          <Text style={styles.cardTitle}>{t("files.zipContents", { count: String(listing.total) })}</Text>
        </View>
      }
      ListFooterComponent={
        listing.total > listing.entries.length ? (
          <Text style={[styles.note, { paddingTop: 8 }]}>{t("files.zipMore", { count: String(listing.total - listing.entries.length) })}</Text>
        ) : undefined
      }
      renderItem={({ item }) => (
        <View style={styles.zipRow}>
          <Text style={styles.zipPath} numberOfLines={1}>
            {item.path}
          </Text>
          {!item.path.endsWith("/") && <Text style={styles.note}>{formatFileSize(item.size)}</Text>}
        </View>
      )}
    />
  );
}

const useStyles = makeStyles((colors) =>
  StyleSheet.create({
    card: {
      flexDirection: "row",
      alignItems: "center",
      gap: 12,
      padding: 14,
      borderRadius: radius.md,
      borderWidth: 1,
      borderColor: colors.line,
      backgroundColor: colors.raised,
    },
    cardTitle: { color: colors.fg, fontSize: 15, fontWeight: "600", flexShrink: 1 },
    cardMeta: { color: colors.subtle, fontSize: 12, marginTop: 2 },
    note: { color: colors.subtle, fontSize: 12 },
    footer: { paddingHorizontal: 16, paddingVertical: 8, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.line },
    row: { flexDirection: "row", borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: colors.line },
    headRow: { backgroundColor: colors.panel },
    cell: { color: colors.body, fontSize: 12.5, paddingHorizontal: 8, paddingVertical: 7 },
    headCell: { color: colors.fg, fontWeight: "600" },
    num: { width: 44, color: colors.subtle, textAlign: "right", fontFamily: mono, fontSize: 11 },
    zipRow: {
      flexDirection: "row",
      alignItems: "center",
      gap: 12,
      paddingVertical: 8,
      borderBottomWidth: StyleSheet.hairlineWidth,
      borderBottomColor: colors.line,
    },
    zipPath: { flex: 1, color: colors.body, fontFamily: mono, fontSize: 12.5 },
  }),
);
