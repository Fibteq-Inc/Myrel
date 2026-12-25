import { useI18n } from "@myrel/i18n/react";
import type { SharedEntry } from "@myrel/protocol";
import { Paperclip } from "lucide-react";
import { formatDateTime } from "../lib/format";
import { MyrelMark } from "../lib/ui";
import { OutsideMarkdown } from "./chat/markdown";

/**
 * A shared thread's messages, as its link shows them: to read only. Its text opens nothing of the
 * project (OutsideMarkdown), files are names, and a question shows the answer it got.
 */
export function SharedEntries({ entries }: { entries: SharedEntry[] }) {
  const { t, locale } = useI18n();
  if (entries.length === 0) return <p className="text-[13px] text-muted">{t("share.empty")}</p>;
  return (
    <ol className="flex flex-col gap-6">
      {entries.map((e, i) => {
        const time = (
          <time dateTime={e.at} className="text-xs text-subtle">
            {formatDateTime(e.at, locale)}
          </time>
        );
        const files = e.files.length > 0 && (
          <ul aria-label={t("share.files")} className="flex max-w-full flex-wrap gap-1.5">
            {e.files.map((name, n) => (
              <li key={n} className="flex min-w-0 items-center gap-1.5 rounded-lg border border-line bg-raised px-2 py-1 text-xs text-muted">
                <Paperclip size={12} aria-hidden="true" className="flex-none" />
                <span className="min-w-0 break-all">{name}</span>
              </li>
            ))}
          </ul>
        );
        if (e.from === "person") {
          return (
            <li key={i} className="flex flex-col items-end gap-1.5">
              <span className="flex max-w-full items-baseline gap-2 text-xs text-muted">
                <span className="min-w-0 truncate">{e.name ?? t("share.formerMember")}</span>
                {time}
              </span>
              {e.body.trim() && (
                <div className="max-w-[85%] whitespace-pre-wrap break-words rounded-2xl rounded-br-md border border-edge bg-bubble px-3.5 py-2.5 text-fg">
                  {e.body}
                </div>
              )}
              {files}
            </li>
          );
        }
        return (
          <li key={i} className="flex gap-3.5">
            <MyrelMark size={28} />
            <div className="flex min-w-0 flex-1 flex-col gap-2.5 pt-0.5">
              <span className="flex items-baseline gap-2 text-xs text-muted">
                Myrel
                {time}
              </span>
              {e.body.trim() && <OutsideMarkdown body={e.body} />}
              {e.questions.map((q, n) => (
                <div key={n} className="rounded-xl border border-line px-3.5 py-2.5 text-[13px]">
                  <p className="font-medium text-fg">{q.question}</p>
                  <p className="mt-1 whitespace-pre-wrap break-words text-muted">{q.answer ?? t("share.noAnswer")}</p>
                </div>
              ))}
              {files}
            </div>
          </li>
        );
      })}
    </ol>
  );
}
