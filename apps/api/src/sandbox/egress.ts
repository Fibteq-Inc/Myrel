import { createDb, schema } from "@myrel/db";
import { CloudNetwork, cloudHostAllowed, DEFAULT_CLOUD_HOSTS } from "@myrel/protocol";
import type { TaskSpec } from "@myrel/runner-core";
import { WorkerEntrypoint } from "cloudflare:workers";
import { eq } from "drizzle-orm";

/**
 * Limited Internet for the cloud sandbox (ProjectSettings.cloudNetwork "limited"): the container starts
 * without Internet access, and every HTTP and HTTPS request it makes comes here instead (Cloudflare
 * Containers' outbound intercepts), which lets through only the allowed hosts. Nothing else leaves the
 * container: other protocols and ports are refused, and DNS answers only through the intercepts.
 */

/** Where the ephemeral CA the HTTPS intercept signs with appears in the container. */
export const EGRESS_CA = "/etc/cloudflare/certs/cloudflare-containers-ca.crt";
/** The system bundle once the CA is added to it (Debian's update-ca-certificates). */
const SYSTEM_BUNDLE = "/etc/ssl/certs/ca-certificates.crt";

/** Written once the system trusts the CA (see EGRESS_ENTRYPOINT and EGRESS_WAIT). */
const EGRESS_READY = "/run/myrel-egress-ready";

/** The container's entrypoint in limited mode: trust the intercept's CA, then wait for work. */
export const EGRESS_ENTRYPOINT = [
  "sh",
  "-c",
  `cp ${EGRESS_CA} /usr/local/share/ca-certificates/cloudflare-containers-ca.crt && update-ca-certificates >/dev/null 2>&1; touch ${EGRESS_READY}; exec sleep infinity`,
];

/** Put before a task's start script in limited mode: waits (up to 10 s) for the entrypoint to trust the CA. */
export const EGRESS_WAIT = `for _ in $(seq 100); do [ -e ${EGRESS_READY} ] && break; sleep 0.1; done\n`;

/** For runtimes with their own CA list: Node, Python's requests and pip, and anything reading SSL_CERT_FILE. */
export const EGRESS_ENV: Record<string, string> = {
  NODE_EXTRA_CA_CERTS: EGRESS_CA,
  REQUESTS_CA_BUNDLE: SYSTEM_BUNDLE,
  PIP_CERT: SYSTEM_BUNDLE,
  SSL_CERT_FILE: SYSTEM_BUNDLE,
};

/** The project column's value: null for open, `{ hosts }` for limited. */
export function storeCloudNetwork(network: CloudNetwork): string | null {
  return network.mode === "open" ? null : JSON.stringify({ hosts: [...new Set(network.hosts)] });
}

export function parseCloudNetwork(stored: string | null): CloudNetwork {
  if (!stored) return { mode: "open" };
  try {
    return CloudNetwork.parse({ mode: "limited", ...(JSON.parse(stored) as object) });
  } catch {
    // A value this server cannot read keeps the sandbox closed rather than open.
    return { mode: "limited", hosts: [] };
  }
}

export async function projectCloudNetwork(env: Env, projectId: string): Promise<CloudNetwork> {
  const [row] = await createDb(env.DB).select({ cloudNetwork: schema.projects.cloudNetwork }).from(schema.projects).where(eq(schema.projects.id, projectId));
  return parseCloudNetwork(row?.cloudNetwork ?? null);
}

/**
 * Every host a limited sandbox may reach for this task: the defaults, the project's own, and the hosts
 * of the addresses the task itself was given (this Myrel server for its tools and model, its workspace).
 */
export function allowedHosts(network: Extract<CloudNetwork, { mode: "limited" }>, spec: TaskSpec): string[] {
  const own = [spec.mcp?.url, spec.model?.baseUrl, spec.skills?.url, spec.workspace?.remote, spec.threadUrl]
    .map((url) => {
      try {
        return url ? new URL(url).hostname.toLowerCase() : null;
      } catch {
        return null;
      }
    })
    .filter((h): h is string => !!h);
  return [...new Set([...DEFAULT_CLOUD_HOSTS, ...own, ...network.hosts])];
}

/** What the intercept knows of the sandbox it guards. */
export type EgressProps = { threadId: string; hosts: string[] };

/**
 * The outbound intercept of a limited sandbox (exported from the Worker's main module, so the Sandbox
 * reaches it as ctx.exports.SandboxEgress). For HTTPS the intercept matches the TLS server name while
 * the request's URL comes from the Host header, which the container controls: the URL is what is
 * checked and what the request goes to, so a request can only ever reach an allowed host.
 */
export class SandboxEgress extends WorkerEntrypoint<Env, EgressProps> {
  override async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    const { threadId, hosts } = this.ctx.props;
    if (cloudHostAllowed(url.hostname, hosts)) {
      // Redirects go back to the container, so each hop is checked again.
      return fetch(new Request(url, request), { redirect: "manual" });
    }
    this.ctx.waitUntil(
      Promise.resolve(this.env.SANDBOX?.getByName(threadId).egressBlocked(url.hostname)).catch((err) => console.warn("could not note a blocked request", err)),
    );
    return new Response(
      `Myrel: this project's cloud sandbox may not reach ${url.hostname}. A project owner or admin can add it under Settings › Models › Cloud sandbox internet.\n`,
      { status: 403, headers: { "content-type": "text/plain; charset=utf-8" } },
    );
  }
}
