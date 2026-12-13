import {
  ApiClient,
  ApiError,
  currentServer,
  normalizeServerUrl,
  probeServer,
  type SessionUser,
  saveServer,
  tokenStoreFor,
  trustedDeviceStoreFor,
} from "@myrel/client";
import type { ServerInfo } from "@myrel/protocol";
import { createContext, type ReactNode, use, useCallback, useEffect, useMemo, useState } from "react";
import { platform } from "./platform";

/** Server a fresh install points at; empty means the user picks one first. */
const DEFAULT_SERVER = (process.env.EXPO_PUBLIC_MYREL_SERVER ?? "").replace(/\/$/, "");

/** Native requests carry the app's own origin (trusted by the API) and never use cookies. */
export function createApi(server: string) {
  return new ApiClient({
    baseUrl: server,
    tokens: tokenStoreFor(platform, server),
    trustedDevice: trustedDeviceStoreFor(platform, server),
    headers: { origin: "myrel://" },
    credentials: "omit",
  });
}

type SessionValue = {
  /** False until the saved server and session are read. */
  ready: boolean;
  /** Origin of the chosen server, "" when none is chosen yet. */
  server: string;
  info: ServerInfo | null;
  api: ApiClient;
  user: SessionUser | null;
  /** Set when the server could not be reached at start-up. */
  offline: boolean;
  retry(): void;
  chooseServer(input: string): Promise<void>;
  /** "twoFactor": the password was right and the account asks for a code too (verifyTwoFactor). */
  signIn(input: { email: string; password: string }): Promise<"signedIn" | "twoFactor">;
  verifyTwoFactor(input: { code: string; recovery?: boolean; trustDevice?: boolean }): Promise<void>;
  /** Reads the session again, e.g. after two-step sign-in was turned on or off. */
  refresh(): Promise<void>;
  signUp(input: { email: string; password: string; name: string; acceptTerms?: boolean }): Promise<void>;
  signOut(): Promise<void>;
  deleteAccount(): Promise<void>;
};

const SessionContext = createContext<SessionValue | null>(null);

export function useSession() {
  const value = use(SessionContext);
  if (!value) throw new Error("useSession outside SessionProvider");
  return value;
}

/** The signed-in API client; only for screens behind the sign-in guard. */
export function useApi() {
  return useSession().api;
}

export function SessionProvider({ children, onSignOut }: { children: ReactNode; onSignOut?: (api: ApiClient) => Promise<void> }) {
  const [ready, setReady] = useState(false);
  const [server, setServer] = useState("");
  const [info, setInfo] = useState<ServerInfo | null>(null);
  const [user, setUser] = useState<SessionUser | null>(null);
  const [offline, setOffline] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const api = useMemo(() => createApi(server), [server]);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      const saved = await currentServer(platform.storage, DEFAULT_SERVER);
      if (cancelled) return;
      setServer(saved);
      if (!saved) return setReady(true);
      try {
        const client = createApi(saved);
        const [serverInfo, session] = await Promise.all([probeServer(saved), client.getSession()]);
        if (cancelled) return;
        setInfo(serverInfo);
        setUser(session?.user ?? null);
        setOffline(false);
      } catch (err) {
        if (cancelled) return;
        // An expired token is a normal sign-out; anything else means we could not check.
        if (err instanceof ApiError && err.status === 401) setUser(null);
        else setOffline(true);
      }
      setReady(true);
    })();
    return () => {
      cancelled = true;
    };
  }, [attempt]);

  const chooseServer = useCallback(async (input: string) => {
    const origin = normalizeServerUrl(input);
    const serverInfo = await probeServer(origin);
    await saveServer(platform.storage, origin);
    setInfo(serverInfo);
    setServer(origin);
    setOffline(false);
    // Tokens are per server: a saved session for this server signs straight in.
    const session = await createApi(origin).getSession().catch(() => null);
    setUser(session?.user ?? null);
  }, []);

  const loadSession = useCallback(async () => {
    const session = await api.getSession();
    setUser(session?.user ?? null);
  }, [api]);

  const value: SessionValue = {
    ready,
    server,
    info,
    api,
    user,
    offline,
    retry: () => {
      setReady(false);
      setAttempt((n) => n + 1);
    },
    chooseServer,
    async signIn(input) {
      const result = await api.signIn(input);
      if ("twoFactorRedirect" in result) return "twoFactor";
      await loadSession();
      return "signedIn";
    },
    async verifyTwoFactor(input) {
      await api.verifyTwoFactor(input);
      await loadSession();
    },
    refresh: loadSession,
    async signUp(input) {
      await api.signUp(input);
      await loadSession();
    },
    async signOut() {
      await onSignOut?.(api).catch(() => {});
      await api.signOut().catch(() => {});
      setUser(null);
    },
    async deleteAccount() {
      // The server drops the sessions and push devices with the account; this clears the local token
      // and, like signing out, what the app cached for the account.
      await api.deleteAccount();
      await onSignOut?.(api).catch(() => {});
      await api.signOut().catch(() => {});
      setUser(null);
    },
  };

  return <SessionContext value={value}>{children}</SessionContext>;
}
