import { type FileKind, fileKind } from "@myrel/client";
import { File, FileArchive, FileCode, FileImage, FileMusic, FileSpreadsheet, FileText, FileVideoCamera, Globe, Presentation } from "lucide-react";

const ICONS: Record<FileKind, typeof File> = {
  image: FileImage,
  pdf: FileText,
  video: FileVideoCamera,
  audio: FileMusic,
  markdown: FileText,
  csv: FileSpreadsheet,
  html: Globe,
  text: FileCode,
  archive: FileArchive,
  office: Presentation,
  other: File,
};

/** A file's kind as an outline icon, in the muted text color. */
export function FileIcon({ path, contentType, size = 15, className = "text-muted" }: { path: string; contentType: string; size?: number; className?: string }) {
  const Icon = ICONS[fileKind(path, contentType)];
  return <Icon size={size} className={`flex-none ${className}`} aria-hidden="true" />;
}
