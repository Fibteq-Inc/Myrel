import { type ConnectorSignIn, SIGN_IN_CODE, splitCommand } from "@myrel/protocol";

/** A command connector's sign-in commands as typed in its form; all empty for none. */
export type SignInDraft = { login: string; finish: string; status: string };

export const NO_SIGN_IN: SignInDraft = { login: "", finish: "", status: "" };

export function signInDraft(signIn: ConnectorSignIn | null | undefined): SignInDraft {
  return { login: signIn?.login ?? "", finish: signIn?.finish ?? "", status: signIn?.status ?? "" };
}

/** What is wrong with the sign-in commands as typed, if anything. */
export function signInProblem(v: SignInDraft): "noLogin" | "quote" | "noCode" | null {
  const [login, finish, status] = [v.login.trim(), v.finish.trim(), v.status.trim()];
  if (!login && (finish || status)) return "noLogin";
  if ([login, finish, status].some((line) => line && !splitCommand(line))) return "quote";
  if (finish && !finish.includes(SIGN_IN_CODE)) return "noCode";
  return null;
}

/** The sign-in to save: null when no sign-in command is given. */
export function signInInput(v: SignInDraft): ConnectorSignIn | null {
  const [login, finish, status] = [v.login.trim(), v.finish.trim(), v.status.trim()];
  if (!login) return null;
  return { login, ...(finish && { finish }), ...(status && { status }) };
}
