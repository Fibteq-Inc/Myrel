/**
 * The shared thread someone opened before signing in, kept in this tab until they have signed in
 * (or up) and are back on it.
 */
const KEY = "myrel.shared";

export function pendingShare(): string | null {
  try {
    return sessionStorage.getItem(KEY);
  } catch {
    return null;
  }
}

export function setPendingShare(token: string | null) {
  try {
    if (token) sessionStorage.setItem(KEY, token);
    else sessionStorage.removeItem(KEY);
  } catch {
    // Storage off: the link works when opened again after signing in.
  }
}
