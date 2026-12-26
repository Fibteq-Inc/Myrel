import { ApiError } from "@myrel/client";
import { useI18n } from "@myrel/i18n/react";
import { useQuery } from "@tanstack/react-query";
import { createFileRoute, Link, redirect } from "@tanstack/react-router";
import { type ReactNode, useEffect } from "react";
import { SharedEntries } from "../components/shared-entries";
import { api, server, sessionQuery } from "../lib/api";
import { formatDateTime } from "../lib/format";
import { setPendingShare } from "../lib/shared-link";
import { Button, errorMessage, MyrelMark } from "../lib/ui";

/**
 * A thread someone shared by link, to read only: outside the app's own layout, since the reader need not
 * be in the project. Someone signed out signs in first and comes back.
 */
export const Route = createFileRoute("/shared/$token")({
  beforeLoad: async ({ context, params }) => {
    const session = await context.queryClient.ensureQueryData(sessionQuery);
    setPendingShare(session ? null : params.token);
    if (!session) throw redirect({ to: "/login" });
  },
  component: SharedThreadPage,
});

function SharedThreadPage() {
  const { t, locale } = useI18n();
  const { token } = Route.useParams();
  const { data, error, refetch, isFetching } = useQuery({ queryKey: ["shared-thread", server, token], queryFn: () => api.sharedThread(token), staleTime: 0 });
  const gone = error instanceof ApiError && error.status === 404;

  useEffect(() => {
    // The page's address is the key to the thread: search engines and other sites are not to get it.
    const robots = Object.assign(document.createElement("meta"), { name: "robots", content: "noindex, nofollow" });
    const referrer = Object.assign(document.createElement("meta"), { name: "referrer", content: "no-referrer" });
    document.head.append(robots, referrer);
    return () => {
      robots.remove();
      referrer.remove();
    };
  }, []);

  useEffect(() => {
    if (!data) return;
    const before = document.title;
    document.title = data.title;
    return () => void (document.title = before);
  }, [data]);

  return (
    <div className="h-full overflow-y-auto bg-ground text-fg">
      <header className="mx-auto flex max-w-3xl items-center justify-between px-5 py-4">
        <Link to="/" className="flex items-center gap-2 rounded text-sm font-semibold outline-none focus-visible:ring-2 focus-visible:ring-accent">
          <MyrelMark size={24} />
          Myrel
        </Link>
      </header>
      <main className="mx-auto max-w-3xl px-5 pb-20 pt-6">
        {data && !gone ? (
          <>
            <h1 className="text-balance break-words text-2xl font-semibold">{data.title}</h1>
            <p className="mb-9 mt-2 text-[13px] text-muted">{t("share.pageAsOf", { time: formatDateTime(data.updatedAt, locale) })}</p>
            <SharedEntries entries={data.entries} />
          </>
        ) : gone ? (
          <Notice title={t("share.goneTitle")} body={t("share.goneBody")}>
            <Link to="/" className="text-sm font-medium text-link hover:underline">
              {t("share.openMyrel")}
            </Link>
          </Notice>
        ) : error ? (
          <Notice title={t("share.loadFailed")} body={errorMessage(error, t)}>
            <Button type="button" disabled={isFetching} onClick={() => void refetch()}>
              {t("share.retry")}
            </Button>
          </Notice>
        ) : (
          <p className="text-sm text-muted">{t("common.loading")}</p>
        )}
      </main>
    </div>
  );
}

function Notice({ title, body, children }: { title: string; body: string; children: ReactNode }) {
  return (
    <div role="alert" className="flex flex-col items-start gap-3">
      <h1 className="text-balance text-2xl font-semibold">{title}</h1>
      <p className="max-w-prose text-sm text-muted">{body}</p>
      {children}
    </div>
  );
}
