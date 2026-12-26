import type {
  ConversationPage,
  ConversationOutline,
  ConversationSearch,
  AddProjectRepoInput,
  Artifact,
  ArtifactVersion,
  ArtifactView,
  AdminSettings,
  BillingGift,
  BillingSummary,
  ApiKey,
  CatalogCategory,
  CatalogPage,
  CheckModels,
  ResearchAction,
  ResearchSummary,
  SharedThread,
  SharePreview,
  ShareThreadInput,
  ThreadShareLink,
  ReviewModels,
  VisualCheckAction,
  ConnectorInputAnswer,
  Connector,
  ConnectorSignInFinish,
  ConnectorSignInStarted,
  ConnectSuggestionInput,
  ConnectSuggestionResult,
  StartSuggestedResult,
  CliSessionList,
  ImportSessionInput,
  ImportSessionResult,
  ProjectTour,
  StartTourInput,
  StartTourResult,
  CreateApiKeyInput,
  CreateConnectorInput,
  CreateSkillInput,
  CreateInviteInput,
  CreateProjectCategoryInput,
  CreateProjectInput,
  CreateReportInput,
  Instructions,
  RepoInstructionFile,
  GiftOffer,
  GithubRepo,
  GithubStatus,
  Invite,
  Me,
  Member,
  AdminErrorGroup,
  AdminFunnel,
  ClientErrorInput,
  MarkMemoryInput,
  MemoryEntry,
  MemoryUpkeepMode,
  MemoryUpkeepState,
  Message,
  Project,
  ProjectNotify,
  ProjectCategory,
  ProjectFile,
  ProjectRepo,
  ProjectIssueDetail,
  ProjectRepoIssues,
  ProjectRole,
  ProjectSettings,
  ProjectWorkspace,
  ProviderId,
  ProviderInfo,
  MergePullInput,
  MergePullResult,
  PullFiles,
  PullMergeState,
  PullRequest,
  PutMemoryInput,
  PairRunnerResult,
  CliAccount,
  ClaudeLoginStart,
  ClaudeSettingsFile,
  ClaudeSettingsInput,
  Runner,
  CliId,
  RunnerDirListing,
  RunnerFolder,
  RunnerList,
  RunnerPairingCode,
  UpdateRunnerInput,
  SetWorkspaceInput,
  Skill,
  SkillDetail,
  SkillRisks,
  Task,
  Thread,
  ThreadFiles,
  TerminalLine,
  TipId,
  ToolMode,
  UpdateAdminSettingsInput,
  UpdateConnectorInput,
  UpdateSkillInput,
  UpdateSkillFromSourceInput,
  UpdateProjectSettingsInput,
  CreateRoutineInputRaw,
  Notification,
  NotificationConfig,
  NotificationSettings,
  PushSubscriptionInput,
  Routine,
  UpdateRoutineInputRaw,
  UsageQuery,
  UsageSummary,
  MyOrgInvitation,
  Organization,
  OrganizationDetail,
  OrgRole,
  CreateSshHostInput,
  SshHost,
  SshHostKey,
  SshLocalKey,
  SshSettings,
  SshRule,
  HomeAgentInput,
  HomeCard,
  HomeCardPick,
  HomeChat,
  HomeForwardSend,
  HomePost,
  HomeSettings,
  HomeThreadPeek,
  HomeSummarySettings,
  StepUpInput,
} from "@myrel/protocol";
import type { TokenStore } from "./token-store";

export type ApiClientOptions = {
  /** Origin of the API, e.g. "https://myrel.example.com". Empty string = same origin (web). */
  baseUrl: string;
  /** Bearer token storage. Omit to use cookies only (same-origin web). */
  tokens?: TokenStore;
  fetch?: typeof fetch;
  /** Sent with every request, e.g. the mobile app's `origin: myrel://`. */
  headers?: Record<string, string>;
  /** Native apps use "omit": they authenticate with the bearer token, never with cookies. */
  credentials?: RequestCredentials;
  /**
   * Where a client without cookies keeps "remember this device" for two-factor sign-in (see
   * apps/api src/two-factor.ts). Only with `tokens`; cookie clients keep it in a cookie.
   */
  trustedDevice?: TokenStore;
};

/** What the password step of a sign-in answers: signed in, or waiting for a second-step code. */
export type SignInResult = { user: SessionUser } | { twoFactorRedirect: true; twoFactorMethods: string[] };

/** A passkey of the signed-in person, as Settings lists it. */
export type Passkey = { id: string; name?: string | null; deviceType: string; backedUp: boolean; createdAt: string };

export type SessionUser = {
  id: string;
  name: string;
  email: string;
  emailVerified?: boolean;
  image?: string | null;
  /** Sign-in asks for a code after the password. Older servers do not send it. */
  twoFactorEnabled?: boolean;
};
export type Session = { user: SessionUser; session: { id: string; expiresAt: string } };

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly body: unknown,
  ) {
    super(
      typeof body === "object" && body && "message" in body ? String(body.message) : `Request failed (${status})`,
    );
  }
}

/** The findings of a skill that was not added (or updated) because of risky commands, if that is why the call failed. */
export function skillRisks(err: unknown): SkillRisks | null {
  if (!(err instanceof ApiError) || err.status !== 409) return null;
  const body = err.body as Partial<SkillRisks> | null;
  return body?.error === "confirm_risky" && Array.isArray(body.findings) && typeof body.confirm === "string" ? (body as SkillRisks) : null;
}

/** Headers that carry two-factor sign-in's cookies for clients without cookies (apps/api src/two-factor.ts). */
const TWO_FACTOR = {
  cookieless: "x-myrel-cookieless",
  challenge: "x-myrel-two-factor",
  trustDevice: "x-myrel-trust-device",
  setChallenge: "set-myrel-two-factor",
  setTrustDevice: "set-myrel-trust-device",
} as const;

export class ApiClient {
  readonly baseUrl: string;
  readonly tokens?: TokenStore;
  private readonly fetchImpl: typeof fetch;
  private readonly headers: Record<string, string>;
  private readonly credentials: RequestCredentials;
  /** The server's D1 bookmark from the latest answer: lets the next request read from a replica that has it. */
  private bookmark: string | null = null;
  private readonly trustedDevice?: TokenStore;
  /** The pending sign-in between the password and the code, for clients without cookies. */
  private twoFactorChallenge: string | null = null;

  constructor(options: ApiClientOptions) {
    this.baseUrl = options.baseUrl.replace(/\/$/, "");
    this.tokens = options.tokens;
    this.fetchImpl = options.fetch ?? ((...args) => fetch(...args));
    this.headers = options.headers ?? {};
    this.credentials = options.credentials ?? "include";
    this.trustedDevice = options.tokens ? options.trustedDevice : undefined;
  }

  async request<T>(path: string, init: { method?: string; body?: unknown; headers?: Record<string, string> } = {}): Promise<T> {
    const res = await this.send(path, {
      method: init.method,
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
      contentType: init.body === undefined ? undefined : "application/json",
      headers: init.headers,
    });
    const text = await res.text();
    const data: unknown = text ? JSON.parse(text) : null;
    if (!res.ok) throw new ApiError(res.status, data);
    return data as T;
  }

  /** Raw fetch with auth applied. Use `request` for JSON endpoints. */
  async send(path: string, init: { method?: string; body?: BodyInit; contentType?: string; headers?: Record<string, string> } = {}): Promise<Response> {
    const headers: Record<string, string> = { ...this.headers, ...init.headers, accept: "application/json" };
    if (init.contentType) headers["content-type"] = init.contentType;
    const token = await this.tokens?.get();
    if (token) headers.authorization = `Bearer ${token}`;
    // Without cookies, the two-factor plugin's cookies travel in headers (see apps/api src/two-factor.ts).
    if (this.tokens) {
      headers[TWO_FACTOR.cookieless] = "1";
      if (this.twoFactorChallenge && path.startsWith("/api/auth/two-factor/verify-")) {
        headers[TWO_FACTOR.challenge] = this.twoFactorChallenge;
      }
      const trusted = path === "/api/auth/sign-in/email" ? await this.trustedDevice?.get() : null;
      if (trusted) headers[TWO_FACTOR.trustDevice] = trusted;
    }
    if (this.bookmark) headers["x-d1-bookmark"] = this.bookmark;

    const res = await this.fetchImpl(`${this.baseUrl}${path}`, {
      method: init.method ?? "GET",
      headers,
      body: init.body,
      credentials: this.credentials,
    });
    // Bookmarks sort by position in the database's history; answers may arrive out of order.
    const bookmark = res.headers.get("x-d1-bookmark");
    if (bookmark && (!this.bookmark || bookmark > this.bookmark)) this.bookmark = bookmark;
    // Better Auth's bearer plugin returns the session token in this header.
    const issued = res.headers.get("set-auth-token");
    if (issued) await this.tokens?.set(issued);
    const challenge = res.headers.get(TWO_FACTOR.setChallenge);
    if (challenge !== null) this.twoFactorChallenge = challenge || null;
    const trusted = res.headers.get(TWO_FACTOR.setTrustDevice);
    if (trusted !== null) await this.trustedDevice?.set(trusted || null);
    return res;
  }

  private async sendJson<T>(path: string, init: { method: string; body: BodyInit; contentType: string }): Promise<T> {
    const res = await this.send(path, init);
    const text = await res.text();
    const data: unknown = text ? JSON.parse(text) : null;
    if (!res.ok) throw new ApiError(res.status, data);
    return data as T;
  }

  // --- auth (Better Auth endpoints) ---

  /**
   * `acceptTerms` is required when the server's info lists legal documents, and `captchaToken` (a
   * solved Turnstile challenge) when it lists a captcha.
   */
  signUp({ captchaToken, ...input }: { email: string; password: string; name: string; acceptTerms?: boolean; captchaToken?: string }) {
    return this.request<{ user: SessionUser }>("/api/auth/sign-up/email", {
      method: "POST",
      body: input,
      ...(captchaToken && { headers: { "x-captcha-response": captchaToken } }),
    });
  }

  /**
   * Emails a link to set a new password (when the server's info says passwordReset). The link leads
   * to `redirectTo` with `?token=`; `captchaToken` as for sign-up.
   */
  async requestPasswordReset({ captchaToken, ...input }: { email: string; redirectTo: string; captchaToken?: string }) {
    await this.request("/api/auth/request-password-reset", {
      method: "POST",
      body: input,
      ...(captchaToken && { headers: { "x-captcha-response": captchaToken } }),
    });
  }

  /** Sets a new password with the token from the emailed link. Every session of the account ends. */
  async resetPassword(input: { token: string; newPassword: string }) {
    await this.request("/api/auth/reset-password", { method: "POST", body: input });
  }

  /**
   * The password step. With two-factor sign-in on, it answers `twoFactorRedirect` and no session yet:
   * finish with verifyTwoFactor (or sign in with a passkey instead).
   */
  signIn(input: { email: string; password: string }) {
    return this.request<SignInResult>("/api/auth/sign-in/email", { method: "POST", body: input });
  }

  /**
   * The second step of a sign-in: a code from the authenticator app, or a recovery code. With
   * `trustDevice`, this device skips the code for 30 days.
   */
  async verifyTwoFactor(input: { code: string; recovery?: boolean; trustDevice?: boolean }) {
    const path = input.recovery ? "/api/auth/two-factor/verify-backup-code" : "/api/auth/two-factor/verify-totp";
    await this.request(path, { method: "POST", body: { code: input.code.trim(), trustDevice: input.trustDevice ?? false } });
    this.twoFactorChallenge = null;
  }

  // --- two-factor sign-in and passkeys (Settings) ---

  /**
   * Starts turning on two-factor sign-in: the authenticator app's `otpauth://` URI and the recovery
   * codes, shown once. It is on only after confirmTwoFactor with the app's first code.
   */
  enableTwoFactor(password: string) {
    return this.request<{ totpURI: string; backupCodes: string[] }>("/api/auth/two-factor/enable", { method: "POST", body: { password } });
  }

  /** The app's first code: two-factor sign-in is on, and sessions on other devices end. */
  async confirmTwoFactor(code: string) {
    await this.request("/api/auth/two-factor/verify-totp", { method: "POST", body: { code: code.trim() } });
  }

  async disableTwoFactor(password: string) {
    await this.request("/api/auth/two-factor/disable", { method: "POST", body: { password } });
  }

  /** New recovery codes; the old ones stop working. */
  async newRecoveryCodes(password: string) {
    return (await this.request<{ backupCodes: string[] }>("/api/auth/two-factor/generate-backup-codes", { method: "POST", body: { password } }))
      .backupCodes;
  }

  /**
   * Proves it is still the person before a step the server answers with step_up_required (see
   * stepUpRequired): the authenticator code (or a recovery code) with two-step sign-in, else the password.
   */
  async stepUp(input: StepUpInput) {
    await this.request("/api/account/step-up", { method: "POST", body: input });
  }

  listPasskeys() {
    return this.request<Passkey[]>("/api/auth/passkey/list-user-passkeys");
  }

  async deletePasskey(id: string) {
    await this.request("/api/auth/passkey/delete-passkey", { method: "POST", body: { id } });
  }

  async renamePasskey(id: string, name: string) {
    await this.request("/api/auth/passkey/update-passkey", { method: "POST", body: { id, name } });
  }

  /** WebAuthn creation options for a new passkey (PublicKeyCredentialCreationOptionsJSON). */
  passkeyRegistrationOptions() {
    return this.request<Record<string, unknown>>("/api/auth/passkey/generate-register-options");
  }

  async verifyPasskeyRegistration(response: unknown, name?: string) {
    await this.request("/api/auth/passkey/verify-registration", { method: "POST", body: { response, name } });
  }

  /** WebAuthn request options for signing in with a passkey (PublicKeyCredentialRequestOptionsJSON). */
  passkeyAuthenticationOptions() {
    return this.request<Record<string, unknown>>("/api/auth/passkey/generate-authenticate-options");
  }

  /** Signs in with the passkey's answer; no password and no code. */
  async signInWithPasskey(response: unknown) {
    await this.request("/api/auth/passkey/verify-authentication", { method: "POST", body: { response } });
  }

  async signOut() {
    try {
      await this.request("/api/auth/sign-out", { method: "POST", body: {} });
    } finally {
      await this.tokens?.set(null);
    }
  }

  getSession() {
    return this.request<Session | null>("/api/auth/get-session");
  }

  /** Sends the signed-in person a new link to verify their address; it comes back to `callbackURL`. */
  async sendVerificationEmail(email: string, callbackURL = "/") {
    await this.request("/api/auth/send-verification-email", { method: "POST", body: { email, callbackURL } });
  }

  // --- projects ---

  async listProjects() {
    return (await this.request<{ projects: Project[] }>("/api/projects")).projects;
  }

  /** The archived projects, which listProjects leaves out; none from a server older than archiving. */
  async listArchivedProjects() {
    return (await this.request<{ projects: Project[] }>("/api/projects?archived=true")).projects.filter((p) => p.archivedAt);
  }

  /** Archives the project for everyone, or restores it. Owners and admins only. */
  async archiveProject(id: string, archived: boolean) {
    return (await this.request<{ project: Project }>(`${projectPath(id)}/archive`, { method: "PUT", body: { archived } })).project;
  }

  async createProject(input: CreateProjectInput) {
    return (await this.request<{ project: Project }>("/api/projects", { method: "POST", body: input })).project;
  }

  /** Pins or unpins the project for the signed-in person only. */
  async pinProject(id: string, pinned: boolean) {
    return (await this.request<{ project: Project }>(`${projectPath(id)}/pin`, { method: "PUT", body: { pinned } })).project;
  }

  /** What the signed-in person is notified about in the project. */
  async setProjectNotify(id: string, notify: ProjectNotify) {
    return (await this.request<{ project: Project }>(`${projectPath(id)}/notify`, { method: "PUT", body: { notify } })).project;
  }

  /** Puts the project in one of the signed-in person's own categories, or in none. */
  async setProjectCategory(id: string, categoryId: string | null) {
    return (await this.request<{ project: Project }>(`${projectPath(id)}/category`, { method: "PUT", body: { categoryId } })).project;
  }

  /** The signed-in person's project categories in their order, of every scope; null from a server without them. */
  async listProjectCategories(): Promise<ProjectCategory[] | null> {
    try {
      return (await this.request<{ categories: ProjectCategory[] }>("/api/project-categories")).categories;
    } catch (err) {
      if (err instanceof ApiError && err.status === 404) return null;
      throw err;
    }
  }

  async createProjectCategory(input: CreateProjectCategoryInput) {
    return (await this.request<{ category: ProjectCategory }>("/api/project-categories", { method: "POST", body: input })).category;
  }

  async renameProjectCategory(id: string, name: string) {
    return (await this.request<{ category: ProjectCategory }>(`/api/project-categories/${encodeURIComponent(id)}`, { method: "PATCH", body: { name } })).category;
  }

  /** Sets the order of one scope's categories. */
  async orderProjectCategories(organizationId: string | null, ids: string[]) {
    return (await this.request<{ categories: ProjectCategory[] }>("/api/project-categories/order", { method: "PUT", body: { organizationId, ids } })).categories;
  }

  /** Deletes a category; its projects stay, without one. */
  async deleteProjectCategory(id: string) {
    await this.request(`/api/project-categories/${encodeURIComponent(id)}`, { method: "DELETE" });
  }

  async getProject(id: string) {
    return (await this.request<{ project: Project }>(`/api/projects/${encodeURIComponent(id)}`)).project;
  }

  async listMembers(projectId: string) {
    return (await this.request<{ members: Member[] }>(`/api/projects/${encodeURIComponent(projectId)}/members`)).members;
  }

  async getProjectSettings(projectId: string) {
    return (await this.request<{ settings: ProjectSettings }>(`${projectPath(projectId)}/settings`)).settings;
  }

  async updateProjectSettings(projectId: string, input: UpdateProjectSettingsInput) {
    return (
      await this.request<{ settings: ProjectSettings }>(`${projectPath(projectId)}/settings`, {
        method: "PATCH",
        body: input,
      })
    ).settings;
  }

  async updateMemberRole(projectId: string, userId: string, role: ProjectRole) {
    await this.request(`${projectPath(projectId)}/members/${encodeURIComponent(userId)}`, {
      method: "PATCH",
      body: { role },
    });
  }

  /** Deletes the project and all its data for everyone. Owners only. */
  async deleteProject(projectId: string) {
    await this.request(projectPath(projectId), { method: "DELETE" });
  }

  /** Removes a member; pass your own id to leave the project. */
  async removeMember(projectId: string, userId: string) {
    await this.request(`${projectPath(projectId)}/members/${encodeURIComponent(userId)}`, { method: "DELETE" });
  }

  /** Reports a message or an artifact of the project to the server's admins. */
  async report(projectId: string, input: CreateReportInput) {
    await this.request(`${projectPath(projectId)}/reports`, { method: "POST", body: input });
  }

  /** Blocks a member for yourself: their messages are hidden from you in every project you share. */
  async blockMember(projectId: string, userId: string) {
    await this.request(`${projectPath(projectId)}/blocks/${encodeURIComponent(userId)}`, { method: "PUT", body: {} });
  }

  async unblockMember(projectId: string, userId: string) {
    await this.request(`${projectPath(projectId)}/blocks/${encodeURIComponent(userId)}`, { method: "DELETE" });
  }

  async listProjectInvites(projectId: string) {
    return (await this.request<{ invites: Invite[] }>(`${projectPath(projectId)}/invites`)).invites;
  }

  async invite(projectId: string, input: CreateInviteInput) {
    return (await this.request<{ invite: Invite }>(`${projectPath(projectId)}/invites`, { method: "POST", body: input }))
      .invite;
  }

  async revokeInvite(projectId: string, inviteId: string) {
    await this.request(`${projectPath(projectId)}/invites/${encodeURIComponent(inviteId)}`, { method: "DELETE" });
  }

  // --- account ---

  async getMe() {
    return (await this.request<{ user: Me }>("/api/account")).user;
  }

  /** Marks the "Get started" list done or hidden for this account, on every device. */
  async markOnboarded() {
    await this.request("/api/account/onboarded", { method: "POST" });
  }

  /** Reports one of the app's own errors to the server (see createErrorReporter). */
  async reportClientError(input: ClientErrorInput) {
    await this.request("/api/account/client-errors", { method: "POST", body: input });
  }

  /** The CLIs that may judge the visual checks of this person's projects that list none (CheckModels); replaces the list. */
  async setCheckModels(checkModels: CheckModels) {
    return (await this.request<{ checkModels: CheckModels }>("/api/account/check-models", { method: "PUT", body: { checkModels } })).checkModels;
  }

  /** The models that judge CLIs' commands in this person's projects that pick none (ReviewModels); replaces them. */
  async setReviewModels(reviewModels: ReviewModels) {
    return (await this.request<{ reviewModels: ReviewModels }>("/api/account/review-models", { method: "PUT", body: { reviewModels } })).reviewModels;
  }

  /** Marks a one-time tip seen for this account, on every device. */
  async markTipSeen(tip: TipId) {
    await this.request(`/api/account/tips/${tip}`, { method: "POST" });
  }

  /** Deletes the signed-in account for good; projects only this person owns go with it. */
  async deleteAccount() {
    await this.request("/api/account", { method: "DELETE" });
  }

  /** Better Auth endpoint. */
  async updateProfile(input: { name: string }) {
    await this.request("/api/auth/update-user", { method: "POST", body: input });
  }

  /** Better Auth endpoint. */
  async changePassword(input: { currentPassword: string; newPassword: string }) {
    await this.request("/api/auth/change-password", { method: "POST", body: { ...input, revokeOtherSessions: true } });
  }

  listProviders() {
    return this.request<{ providers: ProviderInfo[]; serverDefault: ProviderId }>("/api/account/providers");
  }

  async listKeys() {
    return (await this.request<{ keys: ApiKey[] }>("/api/account/keys")).keys;
  }

  async addKey(input: CreateApiKeyInput) {
    return (await this.request<{ key: ApiKey }>("/api/account/keys", { method: "POST", body: input })).key;
  }

  async deleteKey(id: string) {
    await this.request(`/api/account/keys/${encodeURIComponent(id)}`, { method: "DELETE" });
  }

  async listMyInvites() {
    return (await this.request<{ invites: Invite[] }>("/api/account/invites")).invites;
  }

  async acceptInvite(id: string) {
    return this.request<{ projectId: string }>(`/api/account/invites/${encodeURIComponent(id)}/accept`, {
      method: "POST",
      body: {},
    });
  }

  async declineInvite(id: string) {
    await this.request(`/api/account/invites/${encodeURIComponent(id)}`, { method: "DELETE" });
  }

  // --- organizations ---
  // Reads are Myrel's (/api/orgs); changes go through Better Auth's organization endpoints, whose hooks
  // bring the organization's projects in line (apps/api src/orgs).

  async listOrgs() {
    return (await this.request<{ organizations: Organization[] }>("/api/orgs")).organizations;
  }

  async getOrg(id: string) {
    return this.request<OrganizationDetail>(`/api/orgs/${encodeURIComponent(id)}`);
  }

  /** Invitations to organizations addressed to the signed-in person. */
  async listMyOrgInvitations() {
    return (await this.request<{ invitations: MyOrgInvitation[] }>("/api/orgs/invitations")).invitations;
  }

  async createOrg(input: { name: string; slug: string }) {
    // keepCurrentActiveOrganization: Myrel passes the organization explicitly and leaves the session's alone.
    return this.request<{ id: string; name: string; slug: string }>("/api/auth/organization/create", {
      method: "POST",
      body: { ...input, keepCurrentActiveOrganization: true },
    });
  }

  async updateOrg(organizationId: string, data: { name?: string; slug?: string }) {
    await this.request("/api/auth/organization/update", { method: "POST", body: { organizationId, data } });
  }

  /** Only an organization without projects can be deleted. */
  async deleteOrg(organizationId: string) {
    await this.request("/api/auth/organization/delete", { method: "POST", body: { organizationId } });
  }

  async inviteToOrg(organizationId: string, email: string, role: Exclude<OrgRole, "owner">) {
    await this.request("/api/auth/organization/invite-member", { method: "POST", body: { organizationId, email, role, resend: true } });
  }

  async cancelOrgInvitation(invitationId: string) {
    await this.request("/api/auth/organization/cancel-invitation", { method: "POST", body: { invitationId } });
  }

  async acceptOrgInvitation(invitationId: string) {
    await this.request("/api/auth/organization/accept-invitation", { method: "POST", body: { invitationId } });
  }

  async rejectOrgInvitation(invitationId: string) {
    await this.request("/api/auth/organization/reject-invitation", { method: "POST", body: { invitationId } });
  }

  /** `memberId` is the membership's id (OrgMember.id). */
  async updateOrgMemberRole(organizationId: string, memberId: string, role: OrgRole) {
    await this.request("/api/auth/organization/update-member-role", { method: "POST", body: { organizationId, memberId, role } });
  }

  async removeOrgMember(organizationId: string, memberId: string) {
    await this.request("/api/auth/organization/remove-member", { method: "POST", body: { organizationId, memberIdOrEmail: memberId } });
  }

  async leaveOrg(organizationId: string) {
    await this.request("/api/auth/organization/leave", { method: "POST", body: { organizationId } });
  }

  /** Moves a person's own project into one of their organizations; 409 outside_org lists who must join first. */
  async moveProjectToOrg(projectId: string, organizationId: string) {
    return (await this.request<{ project: Project }>(`${projectPath(projectId)}/organization`, { method: "POST", body: { organizationId } })).project;
  }

  // --- connectors (MCP servers) ---

  /** A person's own connectors, or a project's when `projectId` is given. */
  private connectorsPath(projectId?: string) {
    return projectId ? `/api/projects/${encodeURIComponent(projectId)}/connectors` : "/api/account/connectors";
  }

  /** Searches the connector catalog (remote servers from the official MCP Registry). */
  searchConnectorCatalog(q = "", offset = 0, category?: CatalogCategory) {
    const params = new URLSearchParams({ q, offset: String(offset), ...(category && { category }) });
    return this.request<CatalogPage>(`/api/connectors/catalog?${params}`);
  }

  async listConnectors(projectId?: string) {
    return (await this.request<{ connectors: Connector[] }>(this.connectorsPath(projectId))).connectors;
  }

  /** Adds a connector. An OAuth one answers with `authorizeUrl`: open it so the person signs in. */
  createConnector(input: CreateConnectorInput, projectId?: string) {
    return this.request<{ connector: Connector; authorizeUrl?: string }>(this.connectorsPath(projectId), {
      method: "POST",
      body: input,
    });
  }

  async updateConnector(id: string, input: UpdateConnectorInput, projectId?: string) {
    return (
      await this.request<{ connector: Connector }>(`${this.connectorsPath(projectId)}/${encodeURIComponent(id)}`, {
        method: "PATCH",
        body: input,
      })
    ).connector;
  }

  async deleteConnector(id: string, projectId?: string) {
    await this.request(`${this.connectorsPath(projectId)}/${encodeURIComponent(id)}`, { method: "DELETE" });
  }

  /** Reconnects and refreshes the tool list. */
  async checkConnector(id: string, projectId?: string) {
    return (
      await this.request<{ connector: Connector }>(`${this.connectorsPath(projectId)}/${encodeURIComponent(id)}/check`, {
        method: "POST",
        body: {},
      })
    ).connector;
  }

  /** Approves a held tool (by name) or every held one, and dismisses their warnings. */
  async approveConnectorTools(id: string, name?: string, projectId?: string) {
    return (
      await this.request<{ connector: Connector }>(`${this.connectorsPath(projectId)}/${encodeURIComponent(id)}/tools/approve`, {
        method: "POST",
        body: name === undefined ? {} : { name },
      })
    ).connector;
  }

  /** Sets how agents may call some of a remote connector's tools (null: back to the default for its kind). */
  async setConnectorToolModes(id: string, modes: Record<string, ToolMode | null>, projectId?: string) {
    return (
      await this.request<{ connector: Connector }>(`${this.connectorsPath(projectId)}/${encodeURIComponent(id)}/tools/modes`, {
        method: "PUT",
        body: { modes },
      })
    ).connector;
  }

  /** Dismisses an official server's tool warnings. */
  async dismissConnectorWarnings(id: string, projectId?: string) {
    return (
      await this.request<{ connector: Connector }>(`${this.connectorsPath(projectId)}/${encodeURIComponent(id)}/tools/dismiss`, {
        method: "POST",
        body: {},
      })
    ).connector;
  }

  // --- personal skills and connectors in a project ---

  /** The caller's own skills and connectors, each saying whether it is on in this project (they start off). */
  getPersonalInProject(projectId: string) {
    return this.request<{ skills: (Skill & { inProject: boolean })[]; connectors: (Connector & { inProject: boolean })[] }>(
      `/api/projects/${encodeURIComponent(projectId)}/personal`,
    );
  }

  async setPersonalInProject(projectId: string, kind: "skills" | "connectors", id: string, on: boolean) {
    await this.request(`/api/projects/${encodeURIComponent(projectId)}/personal/${kind}/${encodeURIComponent(id)}`, {
      method: "PUT",
      body: { on },
    });
  }

  // --- connector suggestions in a thread ---

  private suggestionPath(projectId: string, threadId: string, suggestionId: string) {
    return `/api/projects/${encodeURIComponent(projectId)}/threads/${encodeURIComponent(threadId)}/connector-suggestions/${encodeURIComponent(suggestionId)}`;
  }

  /**
   * Connects one of a suggestion card's offers as the caller's own connector, on in this project.
   * An answer with `authorizeUrl` needs a sign-in, which comes back to the thread. A Free plan at
   * its limit fails with 402 (`error: "limit_reached"`).
   */
  connectSuggestion(projectId: string, threadId: string, suggestionId: string, input: ConnectSuggestionInput) {
    return this.request<ConnectSuggestionResult>(`${this.suggestionPath(projectId, threadId, suggestionId)}/connect`, { method: "POST", body: input });
  }

  // --- threads shared by link ---

  /** What a link to the thread would show if it were made now. */
  sharePreview(projectId: string, threadId: string) {
    return this.request<SharePreview>(`${projectPath(projectId)}/threads/${encodeURIComponent(threadId)}/share/preview`);
  }

  /** The shared thread's link, for those who may share it. */
  threadShareLink(projectId: string, threadId: string) {
    return this.request<ThreadShareLink>(`${projectPath(projectId)}/threads/${encodeURIComponent(threadId)}/share`);
  }

  /** Makes the thread's link, or updates what it shows, with the messages of a preview (`upTo`). */
  shareThread(projectId: string, threadId: string, input: ShareThreadInput) {
    return this.request<ThreadShareLink>(`${projectPath(projectId)}/threads/${encodeURIComponent(threadId)}/share`, { method: "PUT", body: input });
  }

  /** Ends the link at once; sharing again makes a new one. */
  async unshareThread(projectId: string, threadId: string) {
    await this.request(`${projectPath(projectId)}/threads/${encodeURIComponent(threadId)}/share`, { method: "DELETE" });
  }

  /** What someone's link shows. Fails with 404 once it ended. */
  sharedThread(token: string) {
    return this.request<SharedThread>(`/api/shared/${encodeURIComponent(token)}`);
  }

  // --- suggested threads ---

  /** Starts threads from a card of suggested ones (by their place in its list) as the caller's own asks. */
  startSuggestedThreads(projectId: string, messageId: string, threads: number[]) {
    return this.request<StartSuggestedResult>(`${projectPath(projectId)}/thread-suggestions/${encodeURIComponent(messageId)}/start`, { method: "POST", body: { threads } });
  }

  /** Not now, for the threads a card still suggests. */
  async dismissSuggestedThreads(projectId: string, messageId: string) {
    await this.request(`${projectPath(projectId)}/thread-suggestions/${encodeURIComponent(messageId)}/dismiss`, { method: "POST", body: {} });
  }

  // --- the caller's own Claude Code sessions ---

  /** The caller's latest Claude Code sessions in the project's folder on one of their computers, read from it now. */
  listCliSessions(projectId: string, runnerId: string) {
    return this.request<CliSessionList>(`${projectPath(projectId)}/cli-sessions?runner=${encodeURIComponent(runnerId)}`);
  }

  /** Opens a thread that continues a copy of one of them. */
  importCliSession(projectId: string, input: ImportSessionInput) {
    return this.request<ImportSessionResult>(`${projectPath(projectId)}/cli-sessions`, { method: "POST", body: input });
  }

  // --- getting to know the project ---

  /** Whether the project's chat offers the caller a thread that gets to know it. Older servers answer 404. */
  projectTour(projectId: string) {
    return this.request<ProjectTour>(`${projectPath(projectId)}/tour`);
  }

  /** Starts that thread as the caller's own ask, or returns the one already started. */
  startProjectTour(projectId: string, input: StartTourInput) {
    return this.request<StartTourResult>(`${projectPath(projectId)}/tour/start`, { method: "POST", body: input });
  }

  /** Not now: nobody is offered it again in this project. */
  async dismissProjectTour(projectId: string) {
    await this.request(`${projectPath(projectId)}/tour/dismiss`, { method: "POST", body: {} });
  }

  /**
   * A person's answer to a visual check's card: "accept" the round as it is, or make its screenshots
   * the approved "baseline" later checks compare against.
   */
  async visualCheckAction(projectId: string, threadId: string, checkId: string, action: VisualCheckAction) {
    await this.request(`${projectPath(projectId)}/threads/${encodeURIComponent(threadId)}/visual-checks/${encodeURIComponent(checkId)}/${action}`, {
      method: "POST",
      body: {},
    });
  }

  /** A person's answer to a connector's question on its card: the form's values, or "decline". */
  async answerConnectorInput(projectId: string, threadId: string, cardId: string, answer: ConnectorInputAnswer) {
    await this.request(`${projectPath(projectId)}/threads/${encodeURIComponent(threadId)}/connector-inputs/${encodeURIComponent(cardId)}`, {
      method: "POST",
      body: answer,
    });
  }

  /** Not now: the card closes and the agent does not offer these connectors again in this thread. */
  async dismissSuggestion(projectId: string, threadId: string, suggestionId: string) {
    await this.request(`${this.suggestionPath(projectId, threadId, suggestionId)}/dismiss`, { method: "POST", body: {} });
  }

  // --- skills ---

  /** A person's own skills, or a project's when `projectId` is given. */
  private skillsPath(projectId?: string) {
    return projectId ? `/api/projects/${encodeURIComponent(projectId)}/skills` : "/api/account/skills";
  }

  async listSkills(projectId?: string) {
    return (await this.request<{ skills: Skill[] }>(this.skillsPath(projectId))).skills;
  }

  /** One skill with its SKILL.md. */
  async getSkill(id: string, projectId?: string) {
    return (await this.request<{ skill: SkillDetail }>(`${this.skillsPath(projectId)}/${encodeURIComponent(id)}`)).skill;
  }

  /**
   * Adds a skill. A GitHub source with several skills fails with 409 and a SkillChoices body
   * (`error: "choose_skill"`): add again with `skill` set to one of them. Files with risky
   * commands fail with 409 and a SkillRisks body (`error: "confirm_risky"`, see skillRisks): show
   * the findings, and add again with `confirm` set to its `confirm` if the person agrees.
   */
  async createSkill(input: CreateSkillInput, projectId?: string) {
    return (await this.request<{ skill: Skill }>(this.skillsPath(projectId), { method: "POST", body: input })).skill;
  }

  async updateSkill(id: string, input: UpdateSkillInput, projectId?: string) {
    return (
      await this.request<{ skill: Skill }>(`${this.skillsPath(projectId)}/${encodeURIComponent(id)}`, { method: "PATCH", body: input })
    ).skill;
  }

  /**
   * Takes a GitHub skill again from its branch as it is now. `changed` is false when nothing moved.
   * New files with risky commands fail as in createSkill, until sent again with `confirm`.
   */
  updateSkillFromSource(id: string, projectId?: string, input: UpdateSkillFromSourceInput = {}) {
    return this.request<{ skill: Skill; changed: boolean }>(`${this.skillsPath(projectId)}/${encodeURIComponent(id)}/update`, {
      method: "POST",
      body: input,
    });
  }

  async deleteSkill(id: string, projectId?: string) {
    await this.request(`${this.skillsPath(projectId)}/${encodeURIComponent(id)}`, { method: "DELETE" });
  }

  /** A sign-in link for an OAuth connector. */
  /** Starts a command connector's own sign-in on one of your computers: the link to open, or that it is signed in already. */
  startConnectorSignIn(id: string, runnerId: string, projectId?: string) {
    return this.request<ConnectorSignInStarted>(`${this.connectorsPath(projectId)}/${encodeURIComponent(id)}/sign-in`, {
      method: "POST",
      body: { runnerId },
    });
  }

  /** Whether a command connector's CLI is signed in on that computer; null when it cannot tell. */
  async checkConnectorSignIn(id: string, runnerId: string, projectId?: string) {
    return (
      await this.request<{ signedIn: boolean | null }>(`${this.connectorsPath(projectId)}/${encodeURIComponent(id)}/sign-in/check`, {
        method: "POST",
        body: { runnerId },
      })
    ).signedIn;
  }

  /** Finishes the waiting sign-in with the page's code; the code goes to the computer only. */
  async finishConnectorSignIn(id: string, input: ConnectorSignInFinish, projectId?: string) {
    return (
      await this.request<{ signedIn: boolean | null }>(`${this.connectorsPath(projectId)}/${encodeURIComponent(id)}/sign-in/finish`, {
        method: "POST",
        body: input,
      })
    ).signedIn;
  }

  cancelConnectorSignIn(id: string, runnerId: string, loginId: string, projectId?: string) {
    const query = `runnerId=${encodeURIComponent(runnerId)}&loginId=${encodeURIComponent(loginId)}`;
    return this.request<{ ok: true }>(`${this.connectorsPath(projectId)}/${encodeURIComponent(id)}/sign-in?${query}`, { method: "DELETE" });
  }

  async authorizeConnector(id: string, projectId?: string) {
    return (
      await this.request<{ authorizeUrl: string }>(`${this.connectorsPath(projectId)}/${encodeURIComponent(id)}/authorize`, {
        method: "POST",
        body: {},
      })
    ).authorizeUrl;
  }

  // --- server administration ---

  async getAdminSettings() {
    return (await this.request<{ settings: AdminSettings }>("/api/admin/settings")).settings;
  }

  /** The server's errors, grouped, last seen first (admins). */
  async listAdminErrors() {
    return (await this.request<{ errors: AdminErrorGroup[] }>("/api/admin/errors")).errors;
  }

  /** Marks a group fixed: it goes away until it happens again. */
  async clearAdminError(id: string) {
    await this.request(`/api/admin/errors/${encodeURIComponent(id)}`, { method: "DELETE" });
  }

  /** How far the people who signed up in the last `days` days got (admins). */
  async getAdminFunnel(days = 30) {
    return (await this.request<{ funnel: AdminFunnel }>(`/api/admin/funnel?days=${days}`)).funnel;
  }

  async updateAdminSettings(input: UpdateAdminSettingsInput) {
    return (await this.request<{ settings: AdminSettings }>("/api/admin/settings", { method: "PATCH", body: input }))
      .settings;
  }

  // --- GitHub ---

  getGithubStatus() {
    return this.request<GithubStatus>("/api/github");
  }

  async listGithubRepos() {
    return (await this.request<{ repos: GithubRepo[] }>("/api/github/repos")).repos;
  }

  /**
   * Where the browser goes to connect GitHub: `install` adds the app to an
   * account, `authorize` only signs in to pick up existing installations.
   * It needs the cookie session, so it works from the web app, not a native shell.
   */
  githubConnectUrl(mode: "install" | "authorize", returnTo: string) {
    return `${this.baseUrl}/api/github/connect?mode=${mode}&returnTo=${encodeURIComponent(returnTo)}`;
  }

  async listProjectRepos(projectId: string) {
    return (await this.request<{ repos: ProjectRepo[] }>(`/api/projects/${encodeURIComponent(projectId)}/repos`)).repos;
  }

  /** Each connected repository's issues, open ones unless `state` says otherwise. */
  async listProjectIssues(projectId: string, state: "open" | "closed" | "all" = "open") {
    return (await this.request<{ repos: ProjectRepoIssues[] }>(`/api/projects/${encodeURIComponent(projectId)}/issues?state=${state}`)).repos;
  }

  /** One issue of a connected repository (owner/name) with a page of its comments. */
  async getProjectIssue(projectId: string, repo: string, number: number, page = 1) {
    const path = repo.split("/").map(encodeURIComponent).join("/");
    return (await this.request<{ issue: ProjectIssueDetail }>(`/api/projects/${encodeURIComponent(projectId)}/issues/${path}/${number}?page=${page}`)).issue;
  }

  async addProjectRepo(projectId: string, input: AddProjectRepoInput) {
    return (
      await this.request<{ repo: ProjectRepo }>(`/api/projects/${encodeURIComponent(projectId)}/repos`, {
        method: "POST",
        body: input,
      })
    ).repo;
  }

  async removeProjectRepo(projectId: string, repoId: number) {
    await this.request(`/api/projects/${encodeURIComponent(projectId)}/repos/${repoId}`, { method: "DELETE" });
  }

  getMessages(projectId: string, afterSeq = 0) {
    return this.request<{ messages: Message[]; hasMore: boolean }>(
      `/api/projects/${encodeURIComponent(projectId)}/messages?after=${afterSeq}`,
    );
  }

  /** One page of a conversation (null: the project chat), from its newest message back, or ending before `beforeSeq`. */
  getConversationPage(projectId: string, threadId: string | null, beforeSeq?: number, sinceSeq?: number) {
    const before = beforeSeq ? `&before=${beforeSeq}` : "";
    // `since`: every message down to that one (in pages of RANGE_PAGE_SIZE), for a jump to it.
    const since = sinceSeq ? `&since=${sinceSeq}` : "";
    return this.request<ConversationPage>(
      `/api/projects/${encodeURIComponent(projectId)}/messages?conversation=${encodeURIComponent(threadId ?? "chat")}${before}${since}`,
    );
  }

  /** The strip beside a conversation (null: the project chat): its people's messages, loaded or not. */
  conversationOutline(projectId: string, threadId: string | null) {
    return this.request<ConversationOutline>(
      `/api/projects/${encodeURIComponent(projectId)}/messages/outline?conversation=${encodeURIComponent(threadId ?? "chat")}`,
    );
  }

  /** The messages of a conversation (null: the project chat) where `query` occurs, loaded or not. */
  searchConversation(projectId: string, threadId: string | null, query: string) {
    return this.request<ConversationSearch>(
      `/api/projects/${encodeURIComponent(projectId)}/messages/search?conversation=${encodeURIComponent(threadId ?? "chat")}&q=${encodeURIComponent(query)}`,
    );
  }

  /** A thread's replies that carry a stats line, for its usage breakdown. */
  async threadUsageMessages(projectId: string, threadId: string) {
    const path = `/api/projects/${encodeURIComponent(projectId)}/threads/${encodeURIComponent(threadId)}/usage`;
    return (await this.request<{ messages: Message[] }>(path)).messages;
  }

  // --- project knowledge: instructions, memory, files ---

  async getInstructions(projectId: string) {
    return (await this.request<{ instructions: Instructions }>(`${projectPath(projectId)}/instructions`)).instructions;
  }

  async setInstructions(projectId: string, text: string) {
    const path = `${projectPath(projectId)}/instructions`;
    return (await this.request<{ instructions: Instructions }>(path, { method: "PUT", body: { text } })).instructions;
  }

  /** The connected repositories' own AGENTS.md and CLAUDE.md, read-only. */
  async repoInstructions(projectId: string) {
    return (await this.request<{ files: RepoInstructionFile[] }>(`${projectPath(projectId)}/repo-instructions`)).files;
  }

  async listMemory(projectId: string) {
    return (await this.request<{ memory: MemoryEntry[] }>(`${projectPath(projectId)}/memory`)).memory;
  }

  async putMemory(projectId: string, name: string, input: PutMemoryInput) {
    const path = `${projectPath(projectId)}/memory/${encodeURIComponent(name)}`;
    return (await this.request<{ memory: MemoryEntry }>(path, { method: "PUT", body: input })).memory;
  }

  async markMemory(projectId: string, name: string, input: MarkMemoryInput) {
    const path = `${projectPath(projectId)}/memory/${encodeURIComponent(name)}/mark`;
    return (await this.request<{ memory: MemoryEntry }>(path, { method: "PUT", body: input })).memory;
  }

  async memoryUpkeep(projectId: string) {
    return (await this.request<{ upkeep: MemoryUpkeepState }>(`${projectPath(projectId)}/memory-upkeep`)).upkeep;
  }

  async setMemoryUpkeep(projectId: string, mode: MemoryUpkeepMode) {
    return (await this.request<{ upkeep: MemoryUpkeepState }>(`${projectPath(projectId)}/memory-upkeep`, { method: "PUT", body: { mode } })).upkeep;
  }

  async runMemoryUpkeep(projectId: string) {
    return (await this.request<{ thread: Thread }>(`${projectPath(projectId)}/memory-upkeep/run`, { method: "POST" })).thread;
  }

  async deleteMemory(projectId: string, name: string) {
    await this.request(`${projectPath(projectId)}/memory/${encodeURIComponent(name)}`, { method: "DELETE" });
  }

  async listFiles(projectId: string, prefix = "") {
    const query = prefix ? `?prefix=${encodeURIComponent(prefix)}` : "";
    return (await this.request<{ files: ProjectFile[] }>(`${projectPath(projectId)}/files${query}`)).files;
  }

  /** A file's bytes. Fetched (not linked) so bearer-token apps can preview too. */
  async getFile(projectId: string, path: string): Promise<Blob> {
    const res = await this.send(`${projectPath(projectId)}/files/content?path=${encodeURIComponent(path)}`);
    if (!res.ok) throw new ApiError(res.status, await res.json().catch(() => null));
    return res.blob();
  }

  /** A file in the project's local folders, read from the computer (only its owner can). */
  async getLocalFile(projectId: string, path: string, threadId?: string): Promise<Blob> {
    const thread = threadId ? `&thread=${encodeURIComponent(threadId)}` : "";
    const res = await this.send(`${projectPath(projectId)}/workspace/file?path=${encodeURIComponent(path)}${thread}`);
    if (!res.ok) throw new ApiError(res.status, await res.json().catch(() => null));
    return res.blob();
  }

  async putFile(projectId: string, path: string, body: Blob) {
    const url = `${projectPath(projectId)}/files/content?path=${encodeURIComponent(path)}`;
    const init = { method: "PUT", body, contentType: body.type || "application/octet-stream" };
    return (await this.sendJson<{ file: ProjectFile }>(url, init)).file;
  }

  async deleteFile(projectId: string, path: string) {
    await this.request(`${projectPath(projectId)}/files/content?path=${encodeURIComponent(path)}`, { method: "DELETE" });
  }

  /** Renames or moves a file, or a folder with everything in it; returns the files at their new paths. */
  async moveFile(projectId: string, from: string, to: string) {
    const init = { method: "POST", body: { from, to } };
    return (await this.request<{ files: ProjectFile[] }>(`${projectPath(projectId)}/files/move`, init)).files;
  }

  /** Deletes a folder and every file in it. */
  async deleteFolder(projectId: string, path: string) {
    const url = `${projectPath(projectId)}/files/folder?path=${encodeURIComponent(path)}`;
    return (await this.request<{ deleted: number }>(url, { method: "DELETE" })).deleted;
  }

  /** Uploads a file to attach to a message; send its `path` in `message.send`'s attachments. */
  async upload(projectId: string, name: string, body: Blob) {
    const url = `${projectPath(projectId)}/uploads?name=${encodeURIComponent(name)}`;
    const init = { method: "POST", body, contentType: body.type || "application/octet-stream" };
    return (await this.sendJson<{ file: ProjectFile }>(url, init)).file;
  }

  // --- tasks (run_task) ---

  /**
   * A thread's tasks. Only the running ones and the newest come with their recent terminal output
   * (`log`); the others' is fetched with `taskLog` when opened.
   */
  async listTasks(projectId: string, threadId: string) {
    const path = `/api/projects/${encodeURIComponent(projectId)}/threads/${encodeURIComponent(threadId)}/tasks`;
    return (await this.request<{ tasks: (Task & { log?: TerminalLine[] })[] }>(path)).tasks;
  }

  /** One task's recent terminal output. */
  async taskLog(projectId: string, threadId: string, taskId: string) {
    const path = `/api/projects/${encodeURIComponent(projectId)}/threads/${encodeURIComponent(threadId)}/tasks/${encodeURIComponent(taskId)}/log`;
    return (await this.request<{ log: TerminalLine[] }>(path)).log;
  }

  /** Pull requests the thread's tasks opened, with their live state. */
  async listPullRequests(projectId: string, threadId: string) {
    const path = `/api/projects/${encodeURIComponent(projectId)}/threads/${encodeURIComponent(threadId)}/pull-requests`;
    return (await this.request<{ pullRequests: PullRequest[] }>(path)).pullRequests;
  }

  /** The project's open pull requests, and the ones that changed in the last days. */
  async listProjectPullRequests(projectId: string) {
    return (await this.request<{ pullRequests: PullRequest[] }>(`/api/projects/${encodeURIComponent(projectId)}/pull-requests`)).pullRequests;
  }

  /** A page (from 1) of the files a thread's pull request changes; `nextPage` says whether more follow. */
  pullRequestFiles(projectId: string, threadId: string, repo: string, number: number, page = 1) {
    const base = `/api/projects/${encodeURIComponent(projectId)}/threads/${encodeURIComponent(threadId)}/pull-requests/${number}/files`;
    return this.request<PullFiles>(`${base}?repo=${encodeURIComponent(repo)}&page=${page}`);
  }

  /** Whether the signed-in person may merge a thread's pull request from Myrel, and why not right now. */
  pullRequestMergeState(projectId: string, threadId: string, repo: string, number: number) {
    const base = `/api/projects/${encodeURIComponent(projectId)}/threads/${encodeURIComponent(threadId)}/pull-requests/${number}/merge`;
    return this.request<PullMergeState>(`${base}?repo=${encodeURIComponent(repo)}`);
  }

  /** Merges a thread's pull request at the commit the person saw. */
  mergePullRequest(projectId: string, threadId: string, repo: string, number: number, input: MergePullInput) {
    const base = `/api/projects/${encodeURIComponent(projectId)}/threads/${encodeURIComponent(threadId)}/pull-requests/${number}/merge`;
    return this.request<MergePullResult>(`${base}?repo=${encodeURIComponent(repo)}`, { method: "POST", body: input });
  }

  /** Merges a thread's pull request at the commit the person saw, once its CI passes. */
  async mergeWhenGreen(projectId: string, threadId: string, repo: string, number: number, input: MergePullInput) {
    const base = `/api/projects/${encodeURIComponent(projectId)}/threads/${encodeURIComponent(threadId)}/pull-requests/${number}/merge/when-green`;
    return (await this.request<{ pullRequest: PullRequest }>(`${base}?repo=${encodeURIComponent(repo)}`, { method: "PUT", body: input })).pullRequest;
  }

  /** Calls off a merge waiting for CI; any member may. */
  async cancelMergeWhenGreen(projectId: string, threadId: string, repo: string, number: number) {
    const base = `/api/projects/${encodeURIComponent(projectId)}/threads/${encodeURIComponent(threadId)}/pull-requests/${number}/merge/when-green`;
    return (await this.request<{ pullRequest: PullRequest }>(`${base}?repo=${encodeURIComponent(repo)}`, { method: "DELETE" })).pullRequest;
  }

  /** What the thread's cloud tasks saved: history and the folder or file at `path`. Null when nothing was saved. */
  async threadFiles(projectId: string, threadId: string, path = "") {
    const base = `/api/projects/${encodeURIComponent(projectId)}/threads/${encodeURIComponent(threadId)}/files`;
    return (await this.request<{ workspace: ThreadFiles | null }>(`${base}?path=${encodeURIComponent(path)}`)).workspace;
  }

  cancelTask(projectId: string, threadId: string, taskId: string) {
    const path = `/api/projects/${encodeURIComponent(projectId)}/threads/${encodeURIComponent(threadId)}/tasks/${encodeURIComponent(taskId)}/cancel`;
    return this.request<{ ok: true }>(path, { method: "POST", body: {} });
  }

  /**
   * Puts the files of the thread's worktree on the person's computer back to how they were before
   * this turn (`undo`: undoes the last such restore). Only for the computer's owner.
   */
  restoreTask(projectId: string, threadId: string, taskId: string, undo = false) {
    const path = `/api/projects/${encodeURIComponent(projectId)}/threads/${encodeURIComponent(threadId)}/tasks/${encodeURIComponent(taskId)}/restore`;
    return this.request<{ ok: true; files: number }>(path, { method: "POST", body: { undo } });
  }

  /** Stops the thread's running turn so the messages waiting for it go to its agent now. */
  interruptThread(projectId: string, threadId: string) {
    const path = `/api/projects/${encodeURIComponent(projectId)}/threads/${encodeURIComponent(threadId)}/interrupt`;
    return this.request<{ ok: true }>(path, { method: "POST", body: {} });
  }

  /** Stops the thread's work: its running turn, and anything waiting to continue it on its own. */
  stopThread(projectId: string, threadId: string) {
    const path = `/api/projects/${encodeURIComponent(projectId)}/threads/${encodeURIComponent(threadId)}/stop`;
    return this.request<{ ok: true }>(path, { method: "POST", body: {} });
  }

  // --- usage ---

  /** Model usage across the caller's projects, bucketed by day in the caller's time zone. */
  getUsage(input: UsageQuery) {
    const query = new URLSearchParams({ tzOffset: String(input.tzOffset ?? 0) });
    for (const key of ["days", "from", "to", "projectId", "cli", "runtime", "scope", "org"] as const) {
      const value = input[key];
      if (value) query.set(key, String(value));
    }
    return this.request<UsageSummary>(`/api/usage?${query}`);
  }

  // --- plans and billing (hosted service only; see ServerInfo.billing) ---

  getBilling() {
    return this.request<BillingSummary>("/api/billing");
  }

  /** A Stripe Checkout URL for Pro or Team. */
  startCheckout(input: { plan: "pro" | "team"; interval: "month" | "year"; seats?: number; gift?: string }) {
    return this.request<{ url: string }>("/api/billing/checkout", { method: "POST", body: input });
  }

  /** What a gift link (its token) offers the caller. */
  getGiftOffer(token: string) {
    return this.request<GiftOffer>(`/api/billing/gift/${encodeURIComponent(token)}`);
  }

  /** The server's gift links, for its admins. */
  async listGifts() {
    return (await this.request<{ gifts: BillingGift[] }>("/api/billing/gifts")).gifts;
  }

  /** A new gift link; its URL is shown only now. */
  createGift(input: { note: string; months: number }) {
    return this.request<{ url: string }>("/api/billing/gifts", { method: "POST", body: input });
  }

  revokeGift(id: string) {
    return this.request<null>(`/api/billing/gifts/${encodeURIComponent(id)}`, { method: "DELETE" });
  }

  /** A Stripe billing portal URL: change plan or card, cancel, invoices. */
  openBillingPortal() {
    return this.request<{ url: string }>("/api/billing/portal", { method: "POST", body: {} });
  }

  /** Reads the caller's App Store / Google Play subscriptions again, right after a purchase in the mobile app. */
  syncStorePurchases() {
    return this.request<null>("/api/billing/store/sync", { method: "POST", body: {} });
  }

  addTeamMember(email: string) {
    return this.request<null>("/api/billing/team/members", { method: "POST", body: { email } });
  }

  removeTeamMember(userId: string) {
    return this.request<null>(`/api/billing/team/members/${encodeURIComponent(userId)}`, { method: "DELETE" });
  }

  /** Leaves the Team plan someone added this person to. */
  leaveTeam() {
    return this.request<null>("/api/billing/team/membership", { method: "DELETE" });
  }

  // --- local computers (myrel-runner) ---

  async listRunners() {
    return (await this.runnerList()).runners;
  }

  /** The computers, with the newest myrel-runner version they could update to. */
  runnerList() {
    return this.request<RunnerList>("/api/runners");
  }

  /** Renames a computer or changes its runner's settings (it must be online for those). */
  async updateRunner(id: string, input: UpdateRunnerInput) {
    return (await this.request<{ runner: Runner }>(`/api/runners/${encodeURIComponent(id)}`, { method: "PATCH", body: input })).runner;
  }

  /** Asks the computer to update myrel-runner: after its running tasks, or right away with `now`. */
  /** Updates one of the computer's CLIs with that CLI's own update command, after its running tasks. */
  async updateRunnerCli(id: string, cli: CliId) {
    return (await this.request<{ runner: Runner }>(`/api/runners/${encodeURIComponent(id)}/clis/${encodeURIComponent(cli)}/update`, { method: "POST" }))
      .runner;
  }

  async updateRunnerVersion(id: string, now = false) {
    return (await this.request<{ runner: Runner }>(`/api/runners/${encodeURIComponent(id)}/update`, { method: "POST", body: { now } }))
      .runner;
  }

  /** Starts Claude Code's own browser sign-in for another account on this computer. */
  startClaudeLogin(id: string, name: string) {
    return this.request<ClaudeLoginStart>(`/api/runners/${encodeURIComponent(id)}/claude/accounts`, { method: "POST", body: { name } });
  }

  /** Finishes that sign-in with the code Claude Code showed. */
  async completeClaudeLogin(id: string, loginId: string, code: string) {
    return (
      await this.request<{ account: CliAccount }>(`/api/runners/${encodeURIComponent(id)}/claude/login`, {
        method: "POST",
        body: { loginId, code },
      })
    ).account;
  }

  cancelClaudeLogin(id: string, loginId: string) {
    return this.request<{ ok: true }>(`/api/runners/${encodeURIComponent(id)}/claude/login?loginId=${encodeURIComponent(loginId)}`, {
      method: "DELETE",
    });
  }

  /** A login's settings.json, with secret values replaced by placeholders kept on the computer. */
  readClaudeSettings(id: string, account?: string) {
    const query = account ? `?account=${encodeURIComponent(account)}` : "";
    return this.request<ClaudeSettingsFile>(`/api/runners/${encodeURIComponent(id)}/claude/settings${query}`);
  }

  writeClaudeSettings(id: string, input: ClaudeSettingsInput) {
    return this.request<ClaudeSettingsFile>(`/api/runners/${encodeURIComponent(id)}/claude/settings`, { method: "PUT", body: input });
  }

  /** A short-lived code for `myrel-runner pair`. */
  createPairingCode() {
    return this.request<RunnerPairingCode>("/api/runners/pairing", { method: "POST", body: {} });
  }

  /** Trades a pairing code for a runner login, as `myrel-runner pair` does (the desktop app pairs itself). */
  pairRunner(input: { code: string; name: string; hostname?: string; platform?: string }) {
    return this.request<PairRunnerResult>("/api/runner/pair", { method: "POST", body: input });
  }

  removeRunner(id: string) {
    return this.request<{ ok: true }>(`/api/runners/${encodeURIComponent(id)}`, { method: "DELETE" });
  }

  /** Folders inside `path` on one of your computers (its home folder when absent). */
  listRunnerDirs(id: string, path?: string) {
    const query = path ? `?path=${encodeURIComponent(path)}` : "";
    return this.request<RunnerDirListing>(`/api/runners/${encodeURIComponent(id)}/dirs${query}`);
  }

  /** Makes a folder named `name` inside `path` on one of your computers; returns the new folder's listing. */
  createRunnerDir(id: string, path: string, name: string) {
    return this.request<RunnerDirListing>(`/api/runners/${encodeURIComponent(id)}/dirs`, { method: "POST", body: { path, name } });
  }

  /** Shares a folder on one of your computers, so projects can work in it. */
  async shareRunnerFolder(id: string, path: string) {
    return (
      await this.request<{ folders: RunnerFolder[] }>(`/api/runners/${encodeURIComponent(id)}/folders`, {
        method: "POST",
        body: { path },
      })
    ).folders;
  }

  async unshareRunnerFolder(id: string, path: string) {
    const url = `/api/runners/${encodeURIComponent(id)}/folders?path=${encodeURIComponent(path)}`;
    return (await this.request<{ folders: RunnerFolder[] }>(url, { method: "DELETE" })).folders;
  }

  /** The project's default local folder. */
  async getWorkspace(projectId: string) {
    return (
      await this.request<{ workspace: ProjectWorkspace | null }>(`/api/projects/${encodeURIComponent(projectId)}/workspace`)
    ).workspace;
  }

  /** Every local folder of the project, one per computer, the default first. */
  /** The project's SSH servers and the history of their commands. */
  getSsh(projectId: string) {
    return this.request<SshSettings>(`${projectPath(projectId)}/ssh`);
  }

  /** The keys in ~/.ssh on one of your computers, by name and fingerprint. */
  async listSshKeys(projectId: string, runnerId: string) {
    return (await this.request<{ keys: SshLocalKey[] }>(`${projectPath(projectId)}/ssh/keys?runnerId=${encodeURIComponent(runnerId)}`)).keys;
  }

  /** Adds a server; the computer makes its key (or takes `existingKey`) and only the public half comes back. */
  createSshHost(projectId: string, input: CreateSshHostInput) {
    return this.request<{ host: SshHost; protected: boolean }>(`${projectPath(projectId)}/ssh/hosts`, { method: "POST", body: input });
  }

  /** The server's own keys, fetched from the computer, to compare by fingerprint. */
  async scanSshHost(projectId: string, hostId: string) {
    return (await this.request<{ keys: SshHostKey[] }>(`${this.sshHostPath(projectId, hostId)}/scan`, { method: "POST" })).keys;
  }

  /** Keeps the server key the person confirmed and tries a login. */
  trustSshHost(projectId: string, hostId: string, hostKey: string) {
    return this.request<SshTestResult>(`${this.sshHostPath(projectId, hostId)}/trust`, { method: "POST", body: { hostKey } });
  }

  testSshHost(projectId: string, hostId: string) {
    return this.request<SshTestResult>(`${this.sshHostPath(projectId, hostId)}/test`, { method: "POST" });
  }

  async updateSshHost(projectId: string, hostId: string, rule: SshRule) {
    return (await this.request<{ host: SshHost }>(this.sshHostPath(projectId, hostId), { method: "PATCH", body: { rule } })).host;
  }

  deleteSshHost(projectId: string, hostId: string) {
    return this.request<{ ok: true; keyDeleted: boolean }>(this.sshHostPath(projectId, hostId), { method: "DELETE" });
  }

  private sshHostPath(projectId: string, hostId: string) {
    return `${projectPath(projectId)}/ssh/hosts/${encodeURIComponent(hostId)}`;
  }

  async getWorkspaces(projectId: string) {
    return (
      await this.request<{ workspaces?: ProjectWorkspace[] }>(`/api/projects/${encodeURIComponent(projectId)}/workspace`)
    ).workspaces ?? [];
  }

  /** Makes one of the project's computers its default. Returns the project's local folders. */
  async setDefaultWorkspace(projectId: string, runnerId: string) {
    return (
      await this.request<{ workspaces: ProjectWorkspace[] }>(`/api/projects/${encodeURIComponent(projectId)}/workspace/default`, {
        method: "PUT",
        body: { runnerId },
      })
    ).workspaces;
  }

  async setWorkspace(projectId: string, input: SetWorkspaceInput) {
    return (
      await this.request<{ workspace: ProjectWorkspace }>(`/api/projects/${encodeURIComponent(projectId)}/workspace`, {
        method: "PUT",
        body: input,
      })
    ).workspace;
  }

  /** Adds one of the computer's shared folders to the project's other folders (on `runnerId`, else the default computer). */
  async addWorkspaceFolder(projectId: string, path: string, runnerId?: string) {
    return (
      await this.request<{ workspace: ProjectWorkspace }>(`/api/projects/${encodeURIComponent(projectId)}/workspace/folders`, {
        method: "POST",
        body: { path, ...(runnerId && { runnerId }) },
      })
    ).workspace;
  }

  async removeWorkspaceFolder(projectId: string, path: string, runnerId?: string) {
    const runner = runnerId ? `&runner=${encodeURIComponent(runnerId)}` : "";
    const url = `/api/projects/${encodeURIComponent(projectId)}/workspace/folders?path=${encodeURIComponent(path)}${runner}`;
    return (await this.request<{ workspace: ProjectWorkspace }>(url, { method: "DELETE" })).workspace;
  }

  /** Takes the project off one computer (`runnerId`), or off all of them. */
  async clearWorkspace(projectId: string, runnerId?: string) {
    const runner = runnerId ? `?runner=${encodeURIComponent(runnerId)}` : "";
    await this.request(`/api/projects/${encodeURIComponent(projectId)}/workspace${runner}`, { method: "DELETE" });
  }

  // --- research ---

  /** The project's researches by Claude, newest first. */
  async listResearch(projectId: string) {
    return (await this.request<{ research: ResearchSummary[] }>(`${projectPath(projectId)}/research`)).research;
  }

  /** Stop on a research's card: it ends with what it wrote so far. */
  async researchAction(projectId: string, researchId: string, action: ResearchAction) {
    await this.request(`${projectPath(projectId)}/research/${encodeURIComponent(researchId)}/${action}`, { method: "POST", body: {} });
  }

  // --- artifacts ---

  private artifactsPath(projectId: string, artifactId?: string) {
    const base = `/api/projects/${encodeURIComponent(projectId)}/artifacts`;
    return artifactId ? `${base}/${encodeURIComponent(artifactId)}` : base;
  }

  async listArtifacts(projectId: string) {
    return (await this.request<{ artifacts: Artifact[] }>(this.artifactsPath(projectId))).artifacts;
  }

  getArtifact(projectId: string, artifactId: string) {
    return this.request<{ artifact: Artifact; versions: ArtifactVersion[] }>(this.artifactsPath(projectId, artifactId));
  }

  /** A signed, short-lived link to frame one version (default: latest) from the artifact origin. */
  artifactView(projectId: string, artifactId: string, version?: number) {
    const query = version ? `?version=${version}` : "";
    return this.request<ArtifactView>(`${this.artifactsPath(projectId, artifactId)}/view${query}`);
  }

  /** One version's HTML source, as text. */
  async artifactSource(projectId: string, artifactId: string, version: number): Promise<string> {
    const headers: Record<string, string> = { ...this.headers };
    const token = await this.tokens?.get();
    if (token) headers.authorization = `Bearer ${token}`;
    const res = await this.fetchImpl(`${this.baseUrl}${this.artifactsPath(projectId, artifactId)}/versions/${version}/source`, {
      headers,
      credentials: this.credentials,
    });
    if (!res.ok) throw new ApiError(res.status, null);
    return res.text();
  }

  // --- routines ---

  private routinesPath(projectId: string, routineId?: string) {
    const base = `/api/projects/${encodeURIComponent(projectId)}/routines`;
    return routineId ? `${base}/${encodeURIComponent(routineId)}` : base;
  }

  async listRoutines(projectId: string) {
    return (await this.request<{ routines: Routine[] }>(this.routinesPath(projectId))).routines;
  }

  async createRoutine(projectId: string, input: CreateRoutineInputRaw) {
    return (await this.request<{ routine: Routine }>(this.routinesPath(projectId), { method: "POST", body: input }))
      .routine;
  }

  async updateRoutine(projectId: string, routineId: string, patch: UpdateRoutineInputRaw) {
    const path = this.routinesPath(projectId, routineId);
    return (await this.request<{ routine: Routine }>(path, { method: "PATCH", body: patch })).routine;
  }

  async runRoutine(projectId: string, routineId: string) {
    const path = `${this.routinesPath(projectId, routineId)}/run`;
    return (await this.request<{ routine: Routine }>(path, { method: "POST", body: {} })).routine;
  }

  async deleteRoutine(projectId: string, routineId: string) {
    await this.request(this.routinesPath(projectId, routineId), { method: "DELETE" });
  }

  // --- home coordinator ---

  /**
   * Whose projects the home chat covers, as the app's org switcher picked: an organization's id, or
   * null for the person's own (the server keeps one home coordinator per scope). Set by the app.
   */
  homeScope: string | null = null;

  /** A home chat path, with the scope the server's home coordinator is picked by. */
  private homePath(path: string, query = new URLSearchParams()) {
    if (this.homeScope) query.set("org", this.homeScope);
    const qs = query.toString();
    return `${path}${qs ? `?${qs}` : ""}`;
  }

  /** The person's home chat; before: a page of older messages ending before that point. */
  homeChat(before?: number, since?: number) {
    const query = new URLSearchParams();
    if (before) query.set("before", String(before));
    // since: down to that message, for a jump to one not loaded yet.
    if (since) query.set("since", String(since));
    return this.request<HomeChat & { before: number | null }>(this.homePath("/api/home", query));
  }

  /** The strip beside the home chat: the person's messages, loaded or not. */
  homeOutline() {
    return this.request<ConversationOutline>(this.homePath("/api/home/outline"));
  }

  /** Search inside the home chat, loaded or not. */
  searchHome(query: string) {
    return this.request<ConversationSearch>(this.homePath("/api/home/search", new URLSearchParams({ q: query })));
  }

  /**
   * With `mention`, the message goes straight to that project's chat (or thread) instead of the home
   * coordinator; `attachments` are paths of files already uploaded to that project.
   */
  postHome(body: string, mention?: HomePost["mention"], attachments: string[] = []) {
    return this.request<HomeChat>(this.homePath("/api/home/messages"), {
      method: "POST",
      body: { body, ...(mention && { mention }), ...(attachments.length && { attachments }) },
    });
  }

  retryHome() {
    return this.request<HomeChat>(this.homePath("/api/home/retry"), { method: "POST", body: {} });
  }

  /** While the question waits for the computer: answers it once with the server's model. */
  askHomeServer() {
    return this.request<HomeChat>(this.homePath("/api/home/ask-server"), { method: "POST", body: {} });
  }

  sendHomeForward(messageId: string, input: HomeForwardSend = {}) {
    return this.request<HomeChat>(this.homePath(`/api/home/forwards/${encodeURIComponent(messageId)}/send`), { method: "POST", body: input });
  }

  dismissHomeForward(messageId: string) {
    return this.request<HomeChat>(this.homePath(`/api/home/forwards/${encodeURIComponent(messageId)}/dismiss`), { method: "POST", body: {} });
  }

  writeHomeSummary() {
    return this.request<HomeChat>(this.homePath("/api/home/summary"), { method: "POST", body: {} });
  }

  /** Cards waiting for people across the person's projects, oldest first. */
  async homeCards() {
    return (await this.request<{ cards: HomeCard[] }>("/api/home/cards")).cards;
  }

  async pickHomeCard(input: HomeCardPick) {
    await this.request("/api/home/cards/pick", { method: "POST", body: input });
  }

  /** One thread as the home page previews it: its plan, newest messages, open cards and pull request. */
  homeThread(projectId: string, threadId: string) {
    return this.request<HomeThreadPeek>(`/api/home/threads/${encodeURIComponent(projectId)}/${encodeURIComponent(threadId)}`);
  }

  /** The person's message to a thread from its quick window on the home page. */
  async postHomeThread(projectId: string, threadId: string, body: string) {
    await this.request(`/api/home/threads/${encodeURIComponent(projectId)}/${encodeURIComponent(threadId)}/messages`, { method: "POST", body: { body } });
  }

  homeSettings() {
    return this.request<HomeSettings>("/api/home/settings");
  }

  setHomeAgent(input: HomeAgentInput) {
    return this.request<HomeSettings>(this.homePath("/api/home/settings/agent"), { method: "PUT", body: input });
  }

  setHomeSummary(input: HomeSummarySettings) {
    return this.request<HomeSettings>("/api/home/settings/summary", { method: "PUT", body: input });
  }

  // --- notifications ---

  listNotifications(limit = 50) {
    return this.request<{ notifications: Notification[]; unread: number }>(`/api/notifications?limit=${limit}`);
  }

  async markNotificationsRead(ids: string[] | "all") {
    await this.request("/api/notifications/read", { method: "POST", body: ids === "all" ? { all: true } : { ids } });
  }

  notificationConfig() {
    return this.request<NotificationConfig>("/api/notifications/config");
  }

  notificationSettings() {
    return this.request<NotificationSettings>("/api/notifications/settings");
  }

  updateNotificationSettings(patch: Partial<NotificationSettings>) {
    return this.request<NotificationSettings>("/api/notifications/settings", { method: "PUT", body: patch });
  }

  /** Registers this device for push: a browser's Web Push subscription or the mobile app's Expo token. */
  async registerPush(input: PushSubscriptionInput) {
    await this.request("/api/notifications/subscriptions", { method: "POST", body: input });
  }

  async unregisterPush(endpoint: string) {
    await this.request("/api/notifications/subscriptions", { method: "DELETE", body: { endpoint } });
  }

  /** WebSocket URL for a project's live channel, with the bearer token in the query if present. */
  async projectSocketUrl(projectId: string): Promise<string> {
    // String ops instead of URL setters: React Native's URL polyfill doesn't implement them.
    const origin = (this.baseUrl || globalThis.location?.origin || "").replace(/^http/, "ws");
    const token = await this.tokens?.get();
    const query = token ? `?token=${encodeURIComponent(token)}` : "";
    return `${origin}/api/projects/${encodeURIComponent(projectId)}/ws${query}`;
  }
}

function projectPath(id: string) {
  return `/api/projects/${encodeURIComponent(id)}`;
}

/** How a connection test went. error: why ssh failed (see SshResult), detail: its last lines. */
export type SshTestResult = { ok: boolean; error: string | null; detail: string; host: SshHost };
